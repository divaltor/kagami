import { describe, expect, it, vi } from "bun:test";

vi.mock("@vrtmrz/livesync-commonlib/compat/common/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vrtmrz/livesync-commonlib/compat/common/utils")>();
  return {
    ...actual,
    delay: vi.fn(async () => undefined),
  };
});
vi.mock("@/features/livesync-commands", () => ({
  LiveSyncCommands: class LiveSyncCommands {
    core!: { settings: unknown; services: unknown };
    get settings() {
      return this.core.settings;
    }
    get services() {
      return this.core.services;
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
import { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/livesync-local-db";
import { LocalDatabaseMaintenance } from "./cmd-local-database-mainte";
import { ensureLocalDatabaseMaintenancePrerequisites } from "./maintenance-prerequisites";
import { eventHub, EVENT_REQUEST_PERFORM_GC_V3 } from "@/common/events";

type ChunkStub = { _id: string; _rev: string; type: "leaf"; data: string };
type DeletionDoc = { _id: string; _rev?: string; _deleted?: boolean };
type BulkDocsResult = { ok: true; id: string; rev: string } | { error: true; id: string; status: number; name: string };

function createGarbageCollectionFixture(options: {
  unusedChunkCount: number;
  updateSequences?: Array<number>;
  bulkDocs?: (docs: DeletionDoc[]) => Promise<BulkDocsResult[]>;
  allChunks?: () => Promise<{ used: Set<string>; existing: Map<string, ChunkStub> }>;
  appLifecycle?: { setSuspended: (suspend: boolean) => boolean; isSuspended: () => boolean };
}) {
  const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
  const replicationModes: string[] = [];
  const existing = new Map<string, ChunkStub>(
    Array.from({ length: options.unusedChunkCount }, (_, index): [string, ChunkStub] => {
      const id = `h:unused-${index}`;
      return [id, { _id: id, _rev: `1-${index}`, type: "leaf", data: "" }];
    }),
  );
  const allChunks = vi.fn(options.allChunks ?? (async () => ({ used: new Set<string>(), existing })));
  const sequences = [...(options.updateSequences ?? [])];
  const info = vi.fn(async () => ({ update_seq: sequences.length > 1 ? sequences.shift() : sequences[0] }));
  const bulkDocs = vi.fn(
    options.bulkDocs ??
      (async (docs: DeletionDoc[]) => docs.map(({ _id }) => ({ ok: true, id: _id, rev: "2-deleted" }))),
  );
  const notice = vi.fn();
  Object.assign(maintenance, {
    core: {
      settings: {
        ...DEFAULT_SETTINGS,
        remoteType: REMOTE_COUCHDB,
      },
      services: options.appLifecycle ? { appLifecycle: options.appLifecycle } : undefined,
      replicator: {
        openOneShotReplication: vi.fn(async (...args: unknown[]) => {
          replicationModes.push(String(args[3]));
          return true;
        }),
        getConnectedDeviceList: vi.fn(async () => ({
          accepted_nodes: ["device-a"],
          node_info: {
            "device-a": {
              progress: "10-local",
              device_name: "Device A",
              app_version: "1.12.7",
              plugin_version: "1.0.0-beta.0",
            },
          },
        })),
      },
      confirm: {
        askSelectStringDialogue: vi.fn(async () => "Proceed Garbage Collection"),
      },
    },
    localDatabase: {
      allChunks,
      localDatabase: { info, bulkDocs },
    },
    _notice: notice,
  });
  vi.spyOn(maintenance, "ensureAvailable").mockResolvedValue(true);
  vi.spyOn(maintenance, "compactDatabase").mockResolvedValue(undefined);
  vi.spyOn(maintenance, "clearHash").mockImplementation(() => undefined);
  return { maintenance, replicationModes, allChunks, bulkDocs, notice };
}

function liveSyncDatabaseWith(localDatabase: object): LiveSyncLocalDB {
  const subject = Object.create(LiveSyncLocalDB.prototype) as LiveSyncLocalDB;
  Object.assign(subject, { localDatabase });
  return subject;
}

function createPrerequisites(settingsOverride: Partial<typeof DEFAULT_SETTINGS> = {}) {
  const askSelectStringDialogue = vi.fn(
    async (
      _message: string,
      _buttons: readonly ["Apply and continue", "Cancel"],
      _options: { title: string; defaultAction: "Cancel" },
    ): Promise<"Apply and continue" | "Cancel" | false | undefined> => "Apply and continue",
  );
  const applyPartial = vi.fn(async () => undefined);
  const settings = {
    ...DEFAULT_SETTINGS,
    doNotUseFixedRevisionForChunks: false,
    readChunksOnline: true,
    ...settingsOverride,
  };

  return { settings, askSelectStringDialogue, applyPartial };
}

describe("LocalDatabaseMaintenance prerequisites", () => {
  it("shows Reclaim server space when CouchDB and the local database are ready", () => {
    const commands: Array<{
      id: string;
      name: string;
      checkCallback?: (checking: boolean) => boolean | void;
    }> = [];
    const settings: {
      remoteType: string;
    } = {
      remoteType: REMOTE_COUCHDB,
    };
    let databaseReady = false;
    const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
    Object.assign(maintenance, {
      core: {
        settings,
        services: {
          API: {
            addCommand: vi.fn((command) => commands.push(command)),
          },
        },
      },
      _isDatabaseReady: vi.fn(() => databaseReady),
    });

    vi.mocked(eventHub.onEvent).mockClear();
    maintenance.onload();
    expect(eventHub.onEvent).toHaveBeenCalledTimes(1);
    expect(eventHub.onEvent).toHaveBeenCalledWith(EVENT_REQUEST_PERFORM_GC_V3, expect.any(Function));

    const garbageCollect = commands.find(({ id }) => id === "gc-v3");
    expect(garbageCollect?.name).toBe("Reclaim server space");
    expect(garbageCollect?.checkCallback?.(true)).toBe(false);

    databaseReady = true;
    expect(garbageCollect?.checkCallback?.(true)).toBe(true);

    settings.remoteType = "other";
    expect(garbageCollect?.checkCallback?.(true)).toBe(false);
  });

  it("asks to disable on-demand chunk fetching before maintenance actions", async () => {
    const { settings, askSelectStringDialogue, applyPartial } = createPrerequisites();

    const result = await ensureLocalDatabaseMaintenancePrerequisites({
      operationName: "Garbage Collection",
      settings: {
        readChunksOnline: settings.readChunksOnline,
      },
      askSelectStringDialogue,
      applyPartial,
    });

    expect(result).toBe(true);
    expect(askSelectStringDialogue).toHaveBeenCalledWith(
      expect.stringContaining("Garbage Collection requires the following settings"),
      ["Apply and continue", "Cancel"],
      {
        title: "Garbage Collection prerequisites",
        defaultAction: "Cancel",
      },
    );
    expect(applyPartial).toHaveBeenCalledWith(
      {
        readChunksOnline: false,
      },
      true,
    );
    expect(vi.mocked(askSelectStringDialogue).mock.calls[0]?.[0]).not.toContain("Compute revisions for chunks");
  });

  it("cancels maintenance actions when prerequisite changes are rejected", async () => {
    const { settings, askSelectStringDialogue, applyPartial } = createPrerequisites();
    askSelectStringDialogue.mockResolvedValueOnce("Cancel");

    const result = await ensureLocalDatabaseMaintenancePrerequisites({
      operationName: "Garbage Collection",
      settings: {
        readChunksOnline: settings.readChunksOnline,
      },
      askSelectStringDialogue,
      applyPartial,
    });

    expect(result).toBe(false);
    expect(applyPartial).not.toHaveBeenCalled();
  });

  it("continues without asking when prerequisite settings already match", async () => {
    const { settings, askSelectStringDialogue, applyPartial } = createPrerequisites({
      doNotUseFixedRevisionForChunks: true,
      readChunksOnline: false,
    });

    await ensureLocalDatabaseMaintenancePrerequisites({
      operationName: "Garbage Collection",
      settings: {
        readChunksOnline: settings.readChunksOnline,
      },
      askSelectStringDialogue,
      applyPartial,
    });

    expect(askSelectStringDialogue).not.toHaveBeenCalled();
    expect(applyPartial).not.toHaveBeenCalled();
  });
});

describe("LocalDatabaseMaintenance Garbage Collection V3", () => {
  it("does not report remote compaction as successful after its completion wait times out", async () => {
    const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
    const notice = vi.fn();
    const remoteDatabase = {
      compact: vi.fn(async () => ({ ok: true })),
      info: vi.fn(async () => ({ compact_running: true })),
      close: vi.fn(async () => undefined),
    };
    Object.assign(maintenance, {
      core: {
        replicator: {
          connectRemoteCouchDBWithSetting: vi.fn(async () => ({ db: remoteDatabase })),
        },
        settings: {
          ...DEFAULT_SETTINGS,
          remoteType: REMOTE_COUCHDB,
        },
      },
      _notice: notice,
    });

    await maintenance.compactDatabase();

    expect(notice).toHaveBeenCalledWith("Compaction on remote database timed out.", "gc-compact");
    expect(notice).not.toHaveBeenCalledWith("Compaction on remote database completed successfully.", "gc-compact");
    expect(remoteDatabase.close).toHaveBeenCalledOnce();
  });

  it.each([
    ["no device progress entries", {}],
    [
      "an unparseable device progress entry",
      {
        "device-a": {
          progress: "",
          device_name: "Device A",
          app_version: "1.12.7",
          plugin_version: "1.0.0-beta.0",
        },
      },
    ],
    [
      "a missing device progress entry",
      {
        "device-a": {
          device_name: "Device A",
          app_version: "1.12.7",
          plugin_version: "1.0.0-beta.0",
        },
      },
    ],
  ] as const)("cancels before collection when the milestone has %s", async (_case, nodeInfo) => {
    const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
    const pushModes: string[] = [];
    const allChunks = vi.fn(async () => ({
      used: new Set<string>(),
      existing: new Map(),
    }));
    const replicator = {
      openOneShotReplication: vi.fn(async (...args: unknown[]) => {
        pushModes.push(String(args[3]));
        return true;
      }),
      getConnectedDeviceList: vi.fn(async () => ({
        accepted_nodes: Object.keys(nodeInfo),
        node_info: nodeInfo,
      })),
    };
    const notice = vi.fn();
    Object.assign(maintenance, {
      core: {
        settings: {
          ...DEFAULT_SETTINGS,
          remoteType: REMOTE_COUCHDB,
        },
        replicator,
        confirm: {
          askSelectStringDialogue: vi.fn(async () => "Proceed Garbage Collection"),
        },
      },
      localDatabase: {
        allChunks,
        localDatabase: {
          bulkDocs: vi.fn(async () => []),
        },
      },
      _notice: notice,
    });
    vi.spyOn(maintenance, "ensureAvailable").mockResolvedValue(true);
    vi.spyOn(maintenance, "compactDatabase").mockResolvedValue(undefined);
    vi.spyOn(maintenance, "clearHash").mockImplementation(() => undefined);

    await maintenance.gcv3();

    expect(allChunks).not.toHaveBeenCalled();
    expect(pushModes).toEqual(["sync"]);
    expect(notice).toHaveBeenCalledWith("No connected device information found. Cancelling Garbage Collection.");
  });

  it("keeps chunks referenced by a live conflict revision and deletes only unreachable chunks", async () => {
    const maintenance = Object.create(LocalDatabaseMaintenance.prototype) as LocalDatabaseMaintenance;
    const pushModes: string[] = [];
    const deletedChunks: Array<{ _id: string; _rev?: string; _deleted?: boolean }> = [];
    const allChunks = vi.fn(async () => ({
      used: new Set(["h:winner", "h:conflict"]),
      existing: new Map([
        ["h:winner", { _id: "h:winner", _rev: "1-winner", type: "leaf", data: "winner" }],
        ["h:conflict", { _id: "h:conflict", _rev: "1-conflict", type: "leaf", data: "conflict" }],
        ["h:obsolete", { _id: "h:obsolete", _rev: "1-obsolete", type: "leaf", data: "obsolete" }],
      ]),
    }));
    const rawDocuments = new Map<string, object>([
      [
        "note.md",
        {
          _id: "note.md",
          _rev: "2-winner",
          _conflicts: ["2-conflict"],
          type: "plain",
          children: ["h:winner"],
        },
      ],
      ["h:winner", { _id: "h:winner", _rev: "1-winner", type: "leaf", data: "winner" }],
      ["h:conflict", { _id: "h:conflict", _rev: "1-conflict", type: "leaf", data: "conflict" }],
      ["h:obsolete", { _id: "h:obsolete", _rev: "1-obsolete", type: "leaf", data: "obsolete" }],
    ]);
    const findEntryNames = vi.fn(async function* () {
      yield* rawDocuments.keys();
    });
    const getRaw = vi.fn(async (id: string) => rawDocuments.get(id));
    const localDatabase = {
      allChunks,
      localDatabase: {
        info: vi.fn(async () => ({ doc_count: rawDocuments.size })),
        bulkDocs: vi.fn(async (docs: Array<{ _id: string; _rev?: string; _deleted?: boolean }>) => {
          deletedChunks.push(...docs);
          return docs.map(({ _id }) => ({ ok: true, id: _id, rev: "2-deleted" }));
        }),
      },
      findEntryNames,
      getRaw,
    };
    const replicator = {
      openOneShotReplication: vi.fn(
        async (_settings: typeof DEFAULT_SETTINGS, _showResult: boolean, _ignoreCleanLock: boolean, mode: string) => {
          pushModes.push(mode);
          return true;
        },
      ),
      getConnectedDeviceList: vi.fn(async () => ({
        accepted_nodes: ["device-a"],
        node_info: {
          "device-a": {
            progress: "10-local",
            device_name: "Device A",
            app_version: "1.12.7",
            plugin_version: "1.0.0-beta.0",
          },
        },
      })),
    };
    Object.assign(maintenance, {
      core: {
        settings: {
          ...DEFAULT_SETTINGS,
          remoteType: REMOTE_COUCHDB,
        },
        replicator,
        confirm: {
          askSelectStringDialogue: vi.fn(async () => "Proceed Garbage Collection"),
        },
      },
      localDatabase,
      _notice: vi.fn(),
    });
    vi.spyOn(maintenance, "ensureAvailable").mockResolvedValue(true);
    vi.spyOn(maintenance, "compactDatabase").mockResolvedValue(undefined);
    vi.spyOn(maintenance, "clearHash").mockImplementation(() => undefined);

    await maintenance.gcv3();

    expect(allChunks).toHaveBeenCalledOnce();
    expect(findEntryNames).not.toHaveBeenCalled();
    expect(getRaw).not.toHaveBeenCalled();
    expect(deletedChunks).toEqual([
      {
        _id: "h:obsolete",
        _rev: "1-obsolete",
        _deleted: true,
      },
    ]);
    expect(pushModes).toEqual(["sync", "pushOnly"]);
    expect(maintenance.compactDatabase).toHaveBeenCalledOnce();
  });

  it("states that device progress is the last observed server sequence", async () => {
    const { maintenance } = createGarbageCollectionFixture({ unusedChunkCount: 0 });

    await maintenance.gcv3();

    const askSelectStringDialogue = vi.mocked(maintenance.core.confirm.askSelectStringDialogue);
    expect(askSelectStringDialogue.mock.calls[0]?.[0]).toContain(
      "Device progress is the last server sequence each device reported when it last synchronised. It is not a live lock",
    );
  });

  it("cancels without deleting when the local update sequence advances during the scan", async () => {
    const { maintenance, replicationModes, allChunks, bulkDocs, notice } = createGarbageCollectionFixture({
      unusedChunkCount: 3,
      updateSequences: [5, 6],
    });

    await maintenance.gcv3();

    expect(allChunks).toHaveBeenCalledOnce();
    expect(bulkDocs).not.toHaveBeenCalled();
    expect(replicationModes).toEqual(["sync"]);
    expect(maintenance.compactDatabase).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledWith(
      "Garbage Collection cancelled: the local database changed while scanning (update sequence 5 to 6). No chunks were deleted. Please run it again.",
    );
  });

  it("deletes unused chunks in batches of 100", async () => {
    const { maintenance, replicationModes, bulkDocs, notice } = createGarbageCollectionFixture({
      unusedChunkCount: 250,
      updateSequences: [7],
    });

    await maintenance.gcv3();

    expect(bulkDocs.mock.calls.map(([docs]) => docs.length)).toEqual([100, 100, 50]);
    expect(bulkDocs.mock.calls.flatMap(([docs]) => docs.map(({ _id }) => _id))).toEqual(
      Array.from({ length: 250 }, (_, index) => `h:unused-${index}`),
    );
    expect(replicationModes).toEqual(["sync", "pushOnly"]);
    expect(maintenance.compactDatabase).toHaveBeenCalledOnce();
    expect(notice).toHaveBeenCalledWith(
      expect.stringContaining("Garbage Collection completed. Deleted chunks: 250 / 250."),
    );
  });

  it("stops before pushing or compacting when a deletion batch reports failures", async () => {
    const { maintenance, replicationModes, bulkDocs, notice } = createGarbageCollectionFixture({
      unusedChunkCount: 250,
      updateSequences: [7],
      bulkDocs: async (docs) =>
        docs.map(({ _id }) =>
          _id === "h:unused-150"
            ? { error: true, id: _id, status: 409, name: "conflict" }
            : { ok: true, id: _id, rev: "2-deleted" },
        ),
    });

    await maintenance.gcv3();

    expect(bulkDocs).toHaveBeenCalledTimes(2);
    expect(replicationModes).toEqual(["sync"]);
    expect(maintenance.compactDatabase).not.toHaveBeenCalled();
    expect(maintenance.clearHash).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledWith(
      expect.stringContaining(
        "Garbage Collection stopped: 1 chunk deletions failed (1 conflicts, 0 other errors). Deleted chunks: 199 / 250.",
      ),
    );
    expect(notice).not.toHaveBeenCalledWith(expect.stringContaining("Garbage Collection completed."));
  });

  it.each([false, true])(
    "suspends local processing during the scan and restores an explicit suspension of %p after failure",
    async (initiallySuspended) => {
      let suspended = initiallySuspended;
      const appLifecycle = {
        isSuspended: vi.fn(() => suspended),
        setSuspended: vi.fn((suspend: boolean) => {
          const previous = suspended;
          suspended = suspend;
          return previous;
        }),
      };
      let suspendedDuringScan: boolean | undefined;
      const { maintenance, replicationModes, notice } = createGarbageCollectionFixture({
        unusedChunkCount: 0,
        appLifecycle,
        allChunks: async () => {
          suspendedDuringScan = suspended;
          throw new Error("Could not read conflict revision of note.md while collecting used chunks");
        },
      });

      await maintenance.gcv3();

      expect(suspendedDuringScan).toBe(true);
      expect(suspended).toBe(initiallySuspended);
      expect(appLifecycle.setSuspended.mock.calls).toEqual([[true], [initiallySuspended]]);
      expect(replicationModes).toEqual(["sync"]);
      expect(notice).toHaveBeenCalledWith(
        "Garbage Collection aborted: Could not read conflict revision of note.md while collecting used chunks",
      );
    },
  );
});

describe("LiveSyncLocalDB.allChunks", () => {
  it("returns chunk headers without retaining chunk data", async () => {
    const changes = vi
      .fn()
      .mockResolvedValueOnce({
        results: [
          { seq: 1, id: "h:large", doc: { _id: "h:large", _rev: "1-large", type: "leaf", data: "x".repeat(1024) } },
          { seq: 2, id: "note.md", doc: { _id: "note.md", _rev: "1-note", type: "plain", children: ["h:large"] } },
        ],
      })
      .mockResolvedValueOnce({ results: [] });

    const { used, existing } = await liveSyncDatabaseWith({ changes }).allChunks();

    expect([...used]).toEqual(["h:large"]);
    expect(existing.get("h:large") as unknown).toEqual({ _id: "h:large", _rev: "1-large", type: "leaf", data: "" });
  });

  it("throws instead of skipping an unreadable conflict revision", async () => {
    const changes = vi
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            seq: 1,
            id: "note.md",
            doc: { _id: "note.md", _rev: "2-left", _conflicts: ["2-right"], type: "plain", children: ["h:left"] },
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] });
    const get = vi.fn(async (_id: string, options: { rev?: string }) => ({
      _revs_info: [
        { rev: options.rev ?? "2-left", status: "available" },
        { rev: "1-base", status: "available" },
      ],
    }));
    const bulkGet = vi.fn(async () => ({
      results: [
        { id: "note.md", docs: [{ ok: { _id: "note.md", _rev: "2-left", type: "plain", children: ["h:left"] } }] },
        {
          id: "note.md",
          docs: [{ error: { id: "note.md", rev: "2-right", error: "not_found", reason: "missing" } }],
        },
      ],
    }));

    await expect(liveSyncDatabaseWith({ changes, get, bulkGet }).allChunks()).rejects.toThrow(
      'Could not read conflict revision of note.md while collecting used chunks: {"id":"note.md","rev":"2-right","error":"not_found","reason":"missing"}',
    );
  });
});
