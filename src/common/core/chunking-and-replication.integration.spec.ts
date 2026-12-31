import { describe, expect, it, vi } from "bun:test";
import PouchDB from "pouchdb-core";
import memoryAdapter from "pouchdb-adapter-memory";
import replication from "pouchdb-replication";
import { splitPiecesRabinKarp } from "@lib/string-and-binary/chunks";
import { LayeredChunkManager } from "@lib/managers/layered-chunk-manager";
import { ChangeManager } from "@lib/managers/change-manager";
import { LiveSyncCouchDBReplicator } from "@lib/replication/couchdb/livesync-replicator";
import { ensureRemoteIsCompatible } from "@lib/pouchdb/livesync-db-functions";
import { DEFAULT_SETTINGS, MILESTONE_DOCID } from "@lib/common/types";
import type { DeviceInfo, DocumentID, EntryDoc, EntryLeaf, EntryMilestoneInfo } from "@lib/common/types";

PouchDB.plugin(memoryAdapter);
if (!Object.hasOwn(PouchDB, "replicate")) PouchDB.plugin(replication);

function database() {
  return new PouchDB<EntryDoc>(crypto.randomUUID(), { adapter: "memory" });
}

function leaf(data: string): EntryLeaf {
  return { _id: `h:${new Bun.CryptoHasher("sha256").update(data).digest("hex")}` as DocumentID, type: "leaf", data };
}

function sourceText(length: number) {
  let state = 12_345;
  return Array.from({ length }, () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return String.fromCharCode(32 + (state % 95));
  }).join("");
}

async function chunks(text: string) {
  const split = await splitPiecesRabinKarp(new Blob([text], { type: "text/plain" }), 1024, false, 128);
  return (await Array.fromAsync(split())).map((piece) => leaf(piece));
}

async function expectStored(db: PouchDB.Database<EntryDoc>, expected: EntryLeaf[]) {
  const stored = await db.allDocs<EntryLeaf>({ keys: expected.map((chunk) => chunk._id), include_docs: true });
  expect(stored.rows.map((row) => ("doc" in row ? row.doc?.data : undefined))).toEqual(
    expected.map((chunk) => chunk.data),
  );
}

function uploadReplicator(local: PouchDB.Database<EntryDoc>) {
  // Only the host connection lifecycle is stubbed; scanning, uploads and checkpoints use real PouchDB.
  const replicator: LiveSyncCouchDBReplicator = Object.create(LiveSyncCouchDBReplicator.prototype);
  Object.assign(replicator, {
    env: { services: { database: { localDatabase: { localDatabase: local } } } },
    log: () => {},
    translate: (key: string) => key,
    checkReplicationConnectivity: async () => ({}),
    closeRemoteConnection: async () => {},
  });
  return replicator;
}

const remoteID = 12_345;
const checkpointID = `_local/max_seq_on_chunk-${remoteID}`;
type Checkpoint = ReturnType<LiveSyncCouchDBReplicator["getEmptyMaxEntry"]>;

async function seedUpload(local: PouchDB.Database<EntryDoc>, remote: PouchDB.Database<EntryDoc>) {
  const documents = Array.from({ length: 351 }, (_, index) => leaf(`chunk-${index}`));
  const written = await local.bulkDocs(documents);
  expect(written.every((row) => "ok" in row && row.ok)).toBe(true);
  await remote.put({
    _id: MILESTONE_DOCID,
    type: "milestoneinfo",
    created: remoteID,
  } as EntryMilestoneInfo);
  return documents;
}

describe("PouchDB chunking and replication integration", () => {
  it("persists CDC chunks across 128 KB without redundant writes and recreates an invalidated deletion", async () => {
    const local = database();
    await local.info();
    const changes = new ChangeManager<EntryDoc>({ database: local });
    const manager = new LayeredChunkManager({
      database: local,
      changeManager: changes,
      settingService: { currentSettings: () => DEFAULT_SETTINGS },
      log: () => {},
    } as unknown as ConstructorParameters<typeof LayeredChunkManager>[0]);
    const bulk = vi.spyOn(local, "bulkDocs");
    try {
      const source = sourceText(128_000);
      const before = await chunks(source);
      expect(before.length).toBeGreaterThan(1);
      expect((await manager.write(before, {}, "note.md" as DocumentID)).result).toBe(true);
      await expectStored(local, before);
      expect(before.map((chunk) => chunk.data).join("")).toBe(source);

      const after = await chunks(`${source}x`);
      const persisted = new Set(before.map((chunk) => chunk._id));
      const reusedBytes = after
        .filter((chunk) => persisted.has(chunk._id))
        .reduce((total, chunk) => total + new TextEncoder().encode(chunk.data).byteLength, 0);
      expect(reusedBytes / 128_001).toBeGreaterThan(0.95);
      const newChunks = [
        ...new Map(after.filter((chunk) => !persisted.has(chunk._id)).map((c) => [c._id, c])).values(),
      ];
      expect(newChunks.length).toBeGreaterThan(0);
      bulk.mockClear();
      await manager.write(after, {}, "note.md" as DocumentID);
      expect(bulk).toHaveBeenCalledTimes(1);
      expect(bulk.mock.calls[0][0]).toEqual(newChunks);
      await expectStored(local, after);
      expect(after.map((chunk) => chunk.data).join("")).toBe(`${source}x`);

      const victim = after[0];
      await local.remove(await local.get(victim._id));
      await expect(local.get(victim._id)).rejects.toMatchObject({ status: 404 });
      manager.clearCaches();
      await manager.write(after, {}, "note.md" as DocumentID);
      await expectStored(local, after);
      expect((await local.get(victim._id))._rev).toStartWith("3-");
    } finally {
      bulk.mockRestore();
      manager.destroy();
      changes._changes?.cancel();
      await local.destroy();
    }
  });

  it("pipelines multiple existence-check groups and persists the matching checkpoint", async () => {
    const local = database();
    const remote = database();
    let release = () => {};
    try {
      const documents = await seedUpload(local, remote);
      const replicator = uploadReplicator(local);
      const originalBulk = remote.bulkDocs.bind(remote);
      const originalAll = remote.allDocs.bind(remote);
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let markStarted = () => {};
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      let active = 0;
      let peak = 0;
      let overlapped = false;
      const existenceGroups: number[] = [];
      Object.defineProperty(remote, "bulkDocs", {
        configurable: true,
        value: async (docs: EntryLeaf[], options: PouchDB.Core.BulkDocsOptions) => {
          active++;
          peak = Math.max(peak, active);
          markStarted();
          await gate;
          try {
            return await originalBulk(docs, options);
          } finally {
            active--;
          }
        },
      });
      vi.spyOn(remote, "allDocs").mockImplementation(async (...args: Parameters<typeof remote.allDocs>) => {
        const options = args[0];
        if (options && "keys" in options && options.keys) existenceGroups.push(options.keys.length);
        if (existenceGroups.length === 2) await started;
        if (active > 0) {
          overlapped = true;
          release();
        }
        return originalAll(...args);
      });
      expect(await replicator.sendChunks(DEFAULT_SETTINGS, remote, false)).toBe(true);
      expect(existenceGroups.slice(0, 2)).toEqual([250, 101]);
      expect(overlapped).toBe(true);
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(4);
      await expectStored(remote, documents);
      const checkpoint = await local.get<Checkpoint>(checkpointID);
      expect(String(checkpoint._id)).toBe(checkpointID);
      expect(checkpoint.remoteID).toBe(remoteID);
      expect(checkpoint.maxSeq).toBe((await local.info()).update_seq);
      expect(checkpoint.maxSeq).toBe(351);
    } finally {
      release();
      await local.destroy();
      await remote.destroy();
    }
  });

  it("persists partial successes but retries a failed document before advancing the checkpoint", async () => {
    const local = database();
    const remote = database();
    try {
      const documents = await seedUpload(local, remote);
      const failedChunk = documents[73];
      const replicator = uploadReplicator(local);
      const originalBulk = remote.bulkDocs.bind(remote);
      let injectFailure = true;
      const uploaded: string[][] = [];
      Object.defineProperty(remote, "bulkDocs", {
        configurable: true,
        value: async (docs: EntryLeaf[], options: PouchDB.Core.BulkDocsOptions) => {
          uploaded.push(docs.map((doc) => doc._id));
          if (injectFailure && docs.some((doc) => doc._id === failedChunk._id)) {
            injectFailure = false;
            const results = await originalBulk(
              docs.filter((doc) => doc._id !== failedChunk._id),
              options,
            );
            return [...results, { id: failedChunk._id, error: "forbidden", status: 403 }];
          }
          return originalBulk(docs, options);
        },
      });
      expect(await replicator.sendChunks(DEFAULT_SETTINGS, remote, false)).toBe(false);
      await expect(remote.get(failedChunk._id)).rejects.toMatchObject({ status: 404 });
      await expectStored(remote, documents.slice(0, 73));
      const partial = await local.get<Checkpoint>(checkpointID);
      expect(partial.maxSeq).toBe(73);
      expect(partial.seqStatusMap[74]).toBe(false);
      expect(partial.seqStatusMap[75]).toBe(true);

      uploaded.length = 0;
      expect(await replicator.sendChunks(DEFAULT_SETTINGS, remote, false)).toBe(true);
      expect(uploaded.flat()).toContain(failedChunk._id);
      expect(uploaded.flat()).not.toContain(documents[74]._id);
      await expectStored(remote, documents);
      const recovered = await local.get<Checkpoint>(checkpointID);
      expect(recovered._rev).not.toBe(partial._rev);
      expect(recovered.maxSeq).toBe(351);
      expect(recovered.seqStatusMap[74]).toBe(true);
    } finally {
      await local.destroy();
      await remote.destroy();
    }
  });

  it("coalesces progress-only milestone revisions but persists metadata and elapsed-cadence changes", async () => {
    const remote = database();
    const clock = vi.spyOn(Date, "now");
    let now = 1_800_000_000_000;
    clock.mockImplementation(() => now);
    const device: DeviceInfo = {
      device_name: "integration",
      app_version: "1",
      plugin_version: "1",
      vault_name: "memory",
      progress: "1",
    };
    const check = async (info: DeviceInfo, initial = false) => {
      const milestone = initial ? false : await remote.get<EntryMilestoneInfo>(MILESTONE_DOCID);
      expect(
        await ensureRemoteIsCompatible(
          milestone,
          DEFAULT_SETTINGS,
          "integration-device",
          { min: 1, max: 2, current: 2 },
          info,
          async (updated) => {
            await remote.put(updated);
          },
        ),
      ).toBe("OK");
      return remote.get<EntryMilestoneInfo>(MILESTONE_DOCID);
    };
    try {
      const initial = await check(device, true);
      expect(initial._id).toBe(MILESTONE_DOCID);
      for (const elapsed of [1, 30_000, 60_000]) {
        now = 1_800_000_000_000 + elapsed;
        const unchanged = await check({ ...device, progress: String(elapsed) });
        expect(unchanged._rev).toBe(initial._rev);
        expect(unchanged.node_info["integration-device"].progress).toBe("1");
      }
      const renamed = await check({ ...device, device_name: "renamed", progress: "metadata" });
      expect(renamed._rev).toBe("0-2");
      expect(renamed.node_info["integration-device"].device_name).toBe("renamed");
      expect(renamed.node_info["integration-device"].progress).toBe("metadata");
      now++;
      const elapsed = await check({ ...device, device_name: "renamed", progress: "cadence" });
      expect(elapsed._rev).toBe("0-3");
      expect(elapsed.node_info["integration-device"].last_connected).toBe(now);
      expect(elapsed.node_info["integration-device"].progress).toBe("cadence");
    } finally {
      clock.mockRestore();
      await remote.destroy();
    }
  });
});
