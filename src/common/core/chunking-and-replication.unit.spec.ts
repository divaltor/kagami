import { describe, expect, it, vi } from "bun:test";
import PouchDB from "pouchdb-core";
import memoryAdapter from "pouchdb-adapter-memory";
import { splitPiecesRabinKarp } from "@lib/string-and-binary/chunks";
import { DatabaseWriteLayer } from "@lib/managers/layered-chunk-manager/database-write-layer";
import { LayeredChunkManager } from "@lib/managers/layered-chunk-manager";
import { LiveSyncCouchDBReplicator } from "@lib/replication/couchdb/livesync-replicator";
import { ensureRemoteIsCompatible } from "@lib/pouchdb/livesync-db-functions";
import { DEFAULT_SETTINGS, MILESTONE_DOCID } from "@lib/common/types";
import type { EntryDoc, EntryLeaf, DocumentID, EntryMilestoneInfo, DeviceInfo } from "@lib/common/types";

PouchDB.plugin(memoryAdapter);
function database() {
  return new PouchDB<EntryDoc>(crypto.randomUUID(), { adapter: "memory" });
}
function leaf(id: string, data = id): EntryLeaf {
  return { _id: `h:${id}` as DocumentID, type: "leaf", data };
}
const origin = "note" as DocumentID;
const next = async () => ({
  result: true,
  processed: { cached: 0, hotPack: 0, written: 0, duplicated: 0 },
});
async function split(blob: Blob, max = 1024, min = 128) {
  return Array.fromAsync((await splitPiecesRabinKarp(blob, max, false, min))());
}
function text(length: number) {
  let state = 12_345;
  return Array.from({ length }, () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return String.fromCharCode(32 + (state % 95));
  }).join("");
}

describe("stable content-defined chunking", () => {
  for (const length of [127_999, 128_000, 4 * 1024 * 1024 - 1]) {
    it(`reuses chunk bytes when appending at ${length} bytes`, async () => {
      const source = text(length);
      const before = await split(new Blob([source], { type: "text/plain" }));
      const after = await split(new Blob([`${source}x`], { type: "text/plain" }));
      const existing = new Set(before);
      const reused = after.filter((piece) => existing.has(piece)).reduce((sum, piece) => sum + piece.length, 0);
      expect(reused / (length + 1)).toBeGreaterThan(0.95);
      expect(before.join("")).toBe(source);
      expect(after.join("")).toBe(`${source}x`);
      expect(before.every((piece) => piece.length <= 1024)).toBe(true);
      expect(before.slice(0, -1).every((piece) => piece.length >= 128)).toBe(true);
    });
  }
  it("preserves UTF-8 text and capped binary chunks", async () => {
    const source = "日本語🙂".repeat(3000);
    expect((await split(new Blob([source], { type: "text/plain" }), 300)).join("")).toBe(source);
    const bytes = new TextEncoder().encode(text(12_000));
    const pieces = await split(new Blob([bytes]), 700, 200);
    const decoded = pieces.map((piece) => Uint8Array.from(atob(piece), (char) => char.charCodeAt(0)));
    expect(decoded.every((piece) => piece.length <= 700)).toBe(true);
    expect(decoded.slice(0, -1).every((piece) => piece.length >= 200)).toBe(true);
    expect(Buffer.concat(decoded).equals(Buffer.from(bytes))).toBe(true);
  });
});

describe("confirmed chunk persistence", () => {
  it("deduplicates writes and invalidates deleted or cleared chunks, not transient cache entries", async () => {
    const db = database();
    await db.info();
    let onChange: (change: PouchDB.Core.ChangesResponseChange<EntryDoc>) => void = () => {};
    const manager = new LayeredChunkManager({
      database: db,
      settingService: { currentSettings: () => DEFAULT_SETTINGS },
      changeManager: {
        addCallback: (callback: typeof onChange) => {
          onChange = callback;
          return () => {};
        },
      },
      log: () => {},
    } as unknown as ConstructorParameters<typeof LayeredChunkManager>[0]);
    const bulk = vi.spyOn(db, "bulkDocs");
    try {
      const chunk = leaf("same");
      manager.cacheChunk(chunk);
      await manager.write([chunk, chunk], {}, origin);
      expect(bulk).toHaveBeenCalledTimes(1);
      expect(bulk.mock.calls[0][0]).toHaveLength(1);
      await manager.write([chunk], {}, origin);
      expect(bulk).toHaveBeenCalledTimes(1);
      manager.clearCaches();
      await manager.write([chunk], {}, origin);
      expect(bulk).toHaveBeenCalledTimes(2);
      const stored = await db.get(chunk._id);
      await db.remove(stored);
      onChange({
        id: chunk._id,
        seq: 1,
        changes: [],
        deleted: true,
        doc: { ...chunk, _rev: stored._rev, _deleted: true },
      });
      await manager.write([chunk], {}, origin);
      expect(bulk).toHaveBeenCalledTimes(4);
      expect((await db.get<EntryLeaf>(chunk._id)).data).toBe(chunk.data);
    } finally {
      manager.destroy();
      await db.destroy();
    }
  });
  it("does not remember chunks from failed batches", async () => {
    const db = database();
    await db.info();
    const bulk = vi.spyOn(db, "bulkDocs").mockResolvedValueOnce([{ id: "h:a", error: "forbidden", status: 403 }]);
    const layer = new DatabaseWriteLayer(db);
    try {
      await expect(layer.write([leaf("a")], {}, origin, next)).rejects.toThrow();
      await layer.write([leaf("a")], {}, origin, next);
      expect(bulk).toHaveBeenCalledTimes(2);
    } finally {
      await db.destroy();
    }
  });
});

async function uploadFixture(count: number) {
  const local = database();
  const remote = database();
  await local.bulkDocs(Array.from({ length: count }, (_, index) => leaf(String(index))));
  await remote.put({ _id: MILESTONE_DOCID, type: "milestoneinfo", created: 123 } as EntryMilestoneInfo);
  const replicator: LiveSyncCouchDBReplicator = Object.create(LiveSyncCouchDBReplicator.prototype);
  Object.assign(replicator, {
    env: { services: { database: { localDatabase: { localDatabase: local } } } },
    log: () => {},
    translate: (key: string) => key,
    checkReplicationConnectivity: async () => ({}),
    closeRemoteConnection: async () => {},
  });
  return { local, remote, replicator };
}

describe("verified pipelined chunk uploads", () => {
  it("does not checkpoint beyond a per-document failure", async () => {
    const { local, remote, replicator } = await uploadFixture(3);
    vi.spyOn(remote, "bulkDocs").mockResolvedValueOnce([
      { id: "h:0", ok: true, rev: "1-a" },
      { id: "h:1", status: 403, error: "forbidden" },
      { id: "h:2", status: 409, error: "conflict" },
    ]);
    try {
      expect(await replicator.sendChunks(DEFAULT_SETTINGS, remote, false)).toBe(false);
      const checkpoint = await replicator.getLastTransferredSeqOfChunks(local, 123);
      expect(checkpoint.maxSeq).toBe(1);
      expect(checkpoint.seqStatusMap[2]).toBe(false);
      expect(checkpoint.seqStatusMap[3]).toBe(true);
      expect(await replicator.sendChunks(DEFAULT_SETTINGS, remote, false)).toBe(true);
      expect((await replicator.getLastTransferredSeqOfChunks(local, 123)).maxSeq).toBe(3);
    } finally {
      await local.destroy();
      await remote.destroy();
    }
  });
  it("checks the next group while uploads are in flight, with at most 4 uploads", async () => {
    const { local, remote, replicator } = await uploadFixture(750);
    const originalBulk = remote.bulkDocs.bind(remote);
    const originalAll = remote.allDocs.bind(remote);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let active = 0;
    let peak = 0;
    let overlapped = false;
    Object.defineProperty(remote, "bulkDocs", {
      value: async (docs: EntryLeaf[], options: PouchDB.Core.BulkDocsOptions) => {
        active++;
        peak = Math.max(peak, active);
        await gate;
        try {
          return await originalBulk<EntryDoc>(docs, options);
        } finally {
          active--;
        }
      },
    });
    vi.spyOn(remote, "allDocs").mockImplementation(async (...args: Parameters<typeof remote.allDocs>) => {
      if (active > 0) {
        overlapped = true;
        release();
      }
      return originalAll(...args);
    });
    try {
      expect(await replicator.sendChunks(DEFAULT_SETTINGS, remote, false)).toBe(true);
      expect(overlapped).toBe(true);
      expect(peak).toBeLessThanOrEqual(4);
      expect((await replicator.getLastTransferredSeqOfChunks(local, 123)).maxSeq).toBe(750);
    } finally {
      release();
      await local.destroy();
      await remote.destroy();
    }
  });
});

it("coalesces progress-only milestone writes until the connection cadence or metadata changes", async () => {
  const device: DeviceInfo = {
    device_name: "test",
    app_version: "1",
    plugin_version: "1",
    vault_name: "vault",
    progress: "1",
  };
  let milestone: EntryMilestoneInfo | false = false;
  const update = vi.fn(async (info: EntryMilestoneInfo) => {
    milestone = structuredClone({ ...info, _rev: "1-test" });
  });
  const check = (info = device) =>
    ensureRemoteIsCompatible(
      milestone && structuredClone(milestone),
      DEFAULT_SETTINGS,
      "device",
      { min: 1, max: 2, current: 2 },
      info,
      update,
    );
  const clock = vi.spyOn(Date, "now");
  let now = 1_800_000_000_000;
  clock.mockImplementation(() => now);
  try {
    await check();
    expect(update).toHaveBeenCalledTimes(1);
    await check({ ...device, progress: "2" });
    expect(update).toHaveBeenCalledTimes(1);
    await check({ ...device, progress: "3", device_name: "renamed" });
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1][0].node_info.device.progress).toBe("3");
    now += 60_001;
    await check({ ...device, progress: "4", device_name: "renamed" });
    expect(update).toHaveBeenCalledTimes(3);
    expect(update.mock.calls[2][0].node_info.device.progress).toBe("4");
  } finally {
    clock.mockRestore();
  }
});
