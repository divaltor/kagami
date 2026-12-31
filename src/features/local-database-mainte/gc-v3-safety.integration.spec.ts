import { describe, expect, it, vi } from "bun:test";
import PouchDB from "pouchdb-core";
import MemoryAdapter from "pouchdb-adapter-memory";
import replication from "pouchdb-replication";

vi.mock("@/features/livesync-commands", () => ({
  LiveSyncCommands: class LiveSyncCommands {
    core!: { settings: unknown };
    get settings() {
      return this.core.settings;
    }
  },
}));
vi.mock("@/common/events", () => ({
  EVENT_ANALYSE_DB_USAGE: "analyse",
  EVENT_REQUEST_PERFORM_GC_V3: "gc",
  eventHub: {
    onEvent: vi.fn(),
  },
}));

import { DEFAULT_SETTINGS, REMOTE_COUCHDB } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { DocumentID, EntryDoc, EntryLeaf } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/livesync-local-db";
import { LocalDatabaseMaintenance } from "./cmd-local-database-mainte";

PouchDB.plugin(MemoryAdapter);
if (!Object.hasOwn(PouchDB, "replicate")) PouchDB.plugin(replication);

type FixtureContent = {
  type: "leaf" | "plain";
  data?: string;
  path?: string;
  children?: string[];
  ctime?: number;
  mtime?: number;
  size?: number;
  eden?: Record<string, never>;
};

type FixtureDatabase = PouchDB.Database<FixtureContent>;

type FixtureDocument = PouchDB.Core.PutDocument<FixtureContent> & {
  _id: DocumentID;
  _revisions?: {
    start: number;
    ids: string[];
  };
};

type ChunkScan = { used: Set<string>; existing: Map<string, EntryLeaf> };

type DeletionBatch = { size: number; suspended: boolean };

const DEAD_CHUNK_IDS = Array.from({ length: 125 }, (_, index) => `h:dead-${String(index + 1).padStart(3, "0")}`);
const RETAINED_CHUNK_IDS = ["h:current", "h:shared", "h:base", "h:left", "h:right"];
const ALL_CHUNK_IDS = [...DEAD_CHUNK_IDS, ...RETAINED_CHUNK_IDS];

function chunk(id: string, data = id): FixtureDocument {
  return {
    _id: id as DocumentID,
    type: "leaf",
    data,
  };
}

function note(id: string, children: string[]): FixtureDocument {
  return {
    _id: id as DocumentID,
    type: "plain",
    path: id,
    children,
    ctime: 1,
    mtime: 1,
    size: children.length,
    eden: {},
  };
}

function revision(id: string, rev: string, history: string[], children: string[]): FixtureDocument {
  return {
    ...note(id, children),
    _rev: rev,
    _revisions: {
      start: Number(rev.split("-")[0]),
      ids: history,
    },
  };
}

function liveSyncDatabaseFor(database: FixtureDatabase): LiveSyncLocalDB {
  const subject = Object.create(LiveSyncLocalDB.prototype) as LiveSyncLocalDB;
  Object.assign(subject, {
    localDatabase: database as unknown as PouchDB.Database<EntryDoc>,
  });
  return subject;
}

/**
 * Writes 125 unreachable chunks (one of them referenced only by a superseded revision), a winning
 * chunk, a chunk shared by 2 notes, and a 3-revision conflict whose branches reference their own chunks.
 */
async function populateLocal(local: FixtureDatabase) {
  await local.bulkDocs(ALL_CHUNK_IDS.map((id) => chunk(id)));
  await local.put(note("first.md", ["h:dead-001"]));
  await local.put({ ...(await local.get("first.md")), children: ["h:current"] });
  await local.put(note("second.md", ["h:shared"]));
  await local.put(note("third.md", ["h:shared"]));
  await local.bulkDocs(
    [
      revision("conflicted.md", "1-base", ["base"], ["h:base"]),
      revision("conflicted.md", "2-left", ["left", "base"], ["h:left"]),
      revision("conflicted.md", "2-right", ["right", "base"], ["h:right"]),
    ],
    { new_edits: false },
  );
}

async function deletedChunkIds(database: FixtureDatabase, ids: string[]): Promise<string[]> {
  const { rows } = await database.allDocs({ keys: ids });
  return rows.flatMap((row) => ("value" in row && row.value.deleted ? [row.id] : []));
}

async function expectChunksReadable(database: FixtureDatabase, ids: string[]) {
  for (const id of ids) {
    await expect(database.get(id)).resolves.toMatchObject({ _id: id, type: "leaf", data: id });
  }
}

function createHarness() {
  const databaseName = `livesync-gcv3-safety-${crypto.randomUUID()}`;
  const local = new PouchDB<FixtureContent>(`${databaseName}-local`, { adapter: "memory" });
  const remote = new PouchDB<FixtureContent>(`${databaseName}-remote`, { adapter: "memory" });
  const replica = new PouchDB<FixtureContent>(`${databaseName}-replica`, { adapter: "memory" });
  const liveSyncDatabase = liveSyncDatabaseFor(local);

  const lifecycle = { suspended: false };
  const setSuspended = vi.fn((suspend: boolean) => {
    const previous = lifecycle.suspended;
    lifecycle.suspended = suspend;
    return previous;
  });

  const replicationModes: string[] = [];
  const compactRemote = vi.fn((options?: PouchDB.Core.CompactOptions) => remote.compact(options ?? {}));
  const closeMaintenanceRemote = vi.fn(() => Promise.resolve());
  const replicator = {
    openOneShotReplication: vi.fn(
      async (_settings: typeof DEFAULT_SETTINGS, _showResult: boolean, _ignoreCleanLock: boolean, mode: string) => {
        replicationModes.push(mode);
        if (mode === "sync") {
          await local.sync(remote);
        } else if (mode === "pushOnly") {
          await local.replicate.to(remote);
        } else {
          throw new Error(`Unexpected replication mode: ${mode}`);
        }
        return true;
      },
    ),
    getConnectedDeviceList: vi.fn(() =>
      Promise.resolve({
        accepted_nodes: ["integration-device"],
        node_info: {
          "integration-device": {
            progress: "10-local",
            device_name: "Integration device",
            app_version: "1.12.7",
            plugin_version: "1.0.0-beta.0",
          },
        },
      }),
    ),
    // The remote stays open for assertions, so the maintenance handle only borrows its compaction.
    connectRemoteCouchDBWithSetting: vi.fn(() =>
      Promise.resolve({ db: { compact: compactRemote, info: () => remote.info(), close: closeMaintenanceRemote } }),
    ),
  };

  const notice = vi.fn();
  const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
  Object.assign(maintenance, {
    core: {
      settings: { ...DEFAULT_SETTINGS, remoteType: REMOTE_COUCHDB },
      replicator,
      confirm: {
        askSelectStringDialogue: vi.fn(() => Promise.resolve("Proceed Garbage Collection")),
      },
    },
    services: { appLifecycle: { setSuspended } },
    localDatabase: liveSyncDatabase,
    _notice: notice,
  });
  vi.spyOn(maintenance, "ensureAvailable").mockResolvedValue(true);
  const clearHash = vi.spyOn(maintenance, "clearHash").mockImplementation(() => undefined);

  const deletionBatches: DeletionBatch[] = [];
  const originalBulkDocs = local.bulkDocs.bind(local) as (...args: unknown[]) => unknown;
  // Forward every argument: PouchDB's own `put` calls `bulkDocs` with a callback.
  vi.spyOn(local, "bulkDocs").mockImplementation(((docs: unknown, ...rest: unknown[]) => {
    // Garbage collection writes plain tombstone arrays; `put` and replication use the `{ docs }` form.
    if (Array.isArray(docs) && docs.length > 0 && docs.every((doc: { _deleted?: boolean }) => doc._deleted === true)) {
      deletionBatches.push({ size: docs.length, suspended: lifecycle.suspended });
    }
    return originalBulkDocs(docs, ...rest);
  }) as unknown as typeof local.bulkDocs);

  const originalAllChunks = liveSyncDatabase.allChunks.bind(liveSyncDatabase);
  const scans: { suspended: boolean; result: ChunkScan }[] = [];
  const afterScan = { hook: async () => {} };
  vi.spyOn(liveSyncDatabase, "allChunks").mockImplementation(async (includeDeleted?: boolean) => {
    const suspended = lifecycle.suspended;
    const result = await originalAllChunks(includeDeleted);
    scans.push({ suspended, result });
    await afterScan.hook();
    return result;
  });

  return {
    local,
    remote,
    replica,
    maintenance,
    replicator,
    lifecycle,
    setSuspended,
    replicationModes,
    compactRemote,
    closeMaintenanceRemote,
    notice,
    clearHash,
    deletionBatches,
    scans,
    afterScan,
    async prepare() {
      await populateLocal(local);
      deletionBatches.length = 0;
    },
    async destroy() {
      await Promise.all([local.destroy(), remote.destroy(), replica.destroy()]);
    },
  };
}

function expectSuspensionRestored(harness: ReturnType<typeof createHarness>) {
  expect(harness.setSuspended.mock.calls).toEqual([[true], [false]]);
  expect(harness.lifecycle.suspended).toBe(false);
}

describe("LocalDatabaseMaintenance Garbage Collection V3 safety with memory PouchDB", () => {
  it("tombstones over 100 unreachable chunks in bounded batches and propagates them while keeping live chunks", async () => {
    const harness = createHarness();
    const { local, remote, replica, notice } = harness;
    try {
      await harness.prepare();
      await local.replicate.to(remote);
      await remote.replicate.to(replica);
      await expectChunksReadable(replica, ALL_CHUNK_IDS);

      await harness.maintenance.gcv3();

      expect(harness.scans).toHaveLength(1);
      const [scan] = harness.scans;
      expect(scan.suspended).toBe(true);
      expect(scan.result.existing.size).toBe(ALL_CHUNK_IDS.length);
      for (const [id, header] of scan.result.existing) {
        expect(header).toEqual({ _id: id as DocumentID, _rev: expect.stringMatching(/^1-/u), type: "leaf", data: "" });
      }
      expect([...scan.result.used].sort()).toEqual([...RETAINED_CHUNK_IDS].sort());

      expect(harness.deletionBatches).toEqual([
        { size: 100, suspended: true },
        { size: 25, suspended: true },
      ]);
      expect(notice).toHaveBeenCalledWith(
        expect.stringContaining("Garbage Collection completed. Deleted chunks: 125 / 125."),
      );
      expect(harness.replicationModes).toEqual(["sync", "pushOnly"]);
      expect(harness.compactRemote).toHaveBeenCalledOnce();
      expect(harness.closeMaintenanceRemote).toHaveBeenCalledOnce();
      expect(notice).toHaveBeenCalledWith("Compaction on remote database completed successfully.", "gc-compact");
      expect(harness.clearHash).toHaveBeenCalledOnce();
      expectSuspensionRestored(harness);

      await remote.replicate.to(replica);
      for (const database of [local, remote, replica]) {
        expect(await deletedChunkIds(database, DEAD_CHUNK_IDS)).toEqual(DEAD_CHUNK_IDS);
        expect(await deletedChunkIds(database, RETAINED_CHUNK_IDS)).toEqual([]);
        await expectChunksReadable(database, RETAINED_CHUNK_IDS);
        await expect(database.get("conflicted.md", { conflicts: true })).resolves.toMatchObject({
          _rev: "2-right",
          children: ["h:right"],
          _conflicts: ["2-left"],
        });
        await expect(database.get("second.md")).resolves.toMatchObject({ children: ["h:shared"] });
        await expect(database.get("third.md")).resolves.toMatchObject({ children: ["h:shared"] });
      }
    } finally {
      await harness.destroy();
    }
  });

  it("aborts without deleting or compacting when a local write advances the update sequence during the scan", async () => {
    const harness = createHarness();
    const { local, remote, notice } = harness;
    try {
      await harness.prepare();
      harness.afterScan.hook = async () => {
        await local.put(chunk("h:late"));
      };

      await harness.maintenance.gcv3();

      expect(harness.scans).toHaveLength(1);
      expect(notice).toHaveBeenCalledWith(
        expect.stringContaining("Garbage Collection cancelled: the local database changed while scanning"),
      );
      expect(harness.deletionBatches).toEqual([]);
      expect(harness.replicationModes).toEqual(["sync"]);
      expect(harness.replicator.connectRemoteCouchDBWithSetting).not.toHaveBeenCalled();
      expect(harness.compactRemote).not.toHaveBeenCalled();
      expect(harness.clearHash).not.toHaveBeenCalled();
      expectSuspensionRestored(harness);

      for (const database of [local, remote]) {
        expect(await deletedChunkIds(database, ALL_CHUNK_IDS)).toEqual([]);
        await expectChunksReadable(database, ALL_CHUNK_IDS);
      }
      await expect(local.get("h:late")).resolves.toMatchObject({ data: "h:late" });
      await expect(remote.get("h:late")).rejects.toMatchObject({ status: 404 });
    } finally {
      await harness.destroy();
    }
  });

  it("aborts instead of deleting live chunks when a conflict revision cannot be read", async () => {
    const harness = createHarness();
    const { local, remote, notice } = harness;
    try {
      await harness.prepare();
      const { _conflicts: conflicts = [] } = await local.get("conflicted.md", { conflicts: true });
      expect(conflicts).toEqual(["2-left"]);
      // A real `bulkGet` with `latest` crashes the memory adapter on an unknown revision, so the
      // conflict branch is replaced with the genuine error PouchDB returns for an unreadable revision.
      const unreadableRevision = await local.get("conflicted.md", { rev: "2-unreadable" }).then(
        () => {
          throw new Error("Expected the fixture revision to be unreadable");
        },
        (error: PouchDB.Core.Error) => error,
      );
      expect(unreadableRevision).toMatchObject({ status: 404 });
      const originalBulkGet = local.bulkGet.bind(local);
      const bulkGet = vi.spyOn(local, "bulkGet").mockImplementation((async (options: PouchDB.Core.BulkGetOptions) => {
        const response = await originalBulkGet(options);
        if (!harness.lifecycle.suspended) return response;
        return {
          results: response.results.map((result) => ({
            ...result,
            docs: result.docs.map((revision) =>
              result.id === "conflicted.md" && "ok" in revision && revision.ok._rev === "2-left"
                ? { error: unreadableRevision }
                : revision,
            ),
          })),
        };
      }) as typeof local.bulkGet);

      await harness.maintenance.gcv3();

      expect(bulkGet).toHaveBeenCalled();
      expect(harness.scans).toHaveLength(0);
      expect(notice).toHaveBeenCalledWith(
        expect.stringContaining(
          "Garbage Collection aborted: Could not read conflict revision of conflicted.md while collecting used chunks",
        ),
      );
      expect(harness.deletionBatches).toEqual([]);
      expect(harness.replicationModes).toEqual(["sync"]);
      expect(harness.replicator.connectRemoteCouchDBWithSetting).not.toHaveBeenCalled();
      expect(harness.compactRemote).not.toHaveBeenCalled();
      expect(harness.clearHash).not.toHaveBeenCalled();
      expectSuspensionRestored(harness);

      for (const database of [local, remote]) {
        expect(await deletedChunkIds(database, ALL_CHUNK_IDS)).toEqual([]);
        await expectChunksReadable(database, ALL_CHUNK_IDS);
      }
    } finally {
      await harness.destroy();
    }
  });
});
