import { describe, expect, it } from "bun:test";
import MemoryAdapter from "pouchdb-adapter-memory";
import type { Http } from "@/couchdb/http";
import { CouchDoc } from "@/domain/couch-doc";
import { Settings } from "@/domain/settings";
import { LocalDb } from "@/storage/local-db";
import { Pouch } from "@/storage/pouchdb";
import { EventQueue } from "@/vault/event-queue";
import { SyncGuard } from "@/vault/sync-guard";
import { Conflicts } from "@/sync/conflicts";
import { Log } from "@/sync/log";
import { Reflector } from "@/sync/reflector";
import { Sync } from "@/sync/sync";
import { MemoryVault } from "@test/fixtures/memory-vault";

Pouch.plugin(MemoryAdapter);

let seq = 0;

const PLAIN_CFG: LocalDb.Config = {
  encryption: { kind: "none" },
  caseSensitive: false,
  maxPieceSize: 1024,
  minChunkSize: 20,
};

function openMemoryStore(name: string): LocalDb.Store {
  seq++;
  const pouch = Pouch.open(`${name}-${seq}-${Math.random().toString(36).slice(2)}`, { adapter: "memory" });
  return new LocalDb.Store(() => pouch, PLAIN_CFG);
}

async function conflictsOf(db: LocalDb.Store, docId: string): Promise<readonly string[] | undefined> {
  const note = await db.getNote(docId, { conflicts: true });
  return note?._conflicts;
}

async function readText(db: LocalDb.Store, docId: string): Promise<string | null> {
  const note = await db.getNote(docId);
  if (note === null) return null;
  const content = await db.readContent(note);
  return content.kind === "text" ? content.text : null;
}

async function createConflictedPair(
  dbA: LocalDb.Store,
  dbB: LocalDb.Store,
  baseText: string,
  textA: string,
  textB: string,
  mtimeA: number,
  mtimeB: number,
): Promise<string> {
  const base = await dbA.putFile({
    path: "shared.md",
    ctime: 1000,
    mtime: 1000,
    size: baseText.length,
    content: { kind: "text", text: baseText },
  });
  await dbA.pouch.replicate.to(dbB.pouch);
  await dbA.putFile({
    path: "shared.md",
    ctime: 1000,
    mtime: mtimeA,
    size: textA.length,
    content: { kind: "text", text: textA },
  });
  await dbB.putFile({
    path: "shared.md",
    ctime: 1000,
    mtime: mtimeB,
    size: textB.length,
    content: { kind: "text", text: textB },
  });
  await dbB.pouch.replicate.to(dbA.pouch);
  return base.id;
}

describe("VaultEventQueue and SyncGuard invariants", () => {
  it("coalesces duplicate path mutations and splits renames into delete plus upsert", async () => {
    const delivered: EventQueue.Event[] = [];
    const scheduled: (() => void)[] = [];
    let cancelledCount = 0;
    const queue = new EventQueue.Queue(
      async (event) => {
        delivered.push(event);
        await Promise.resolve();
      },
      (task) => {
        scheduled.push(task);
        return () => {
          cancelledCount++;
        };
      },
    );

    queue.enqueue({ kind: "upsert", path: "a.md" });
    queue.enqueue({ kind: "upsert", path: "a.md" });
    queue.enqueue({ kind: "rename", oldPath: "b.md", newPath: "c.md" });
    expect(scheduled).toHaveLength(3);
    expect(cancelledCount).toBe(2);

    await queue.flush();
    expect(delivered).toEqual([
      { kind: "upsert", path: "a.md" },
      { kind: "delete", path: "b.md" },
      { kind: "upsert", path: "c.md" },
    ]);
  });

  it("trips SyncGuard at the configured threshold and allows deletions only after bypass or reset", () => {
    const trippedBatches: (readonly string[])[] = [];
    const guard = new SyncGuard.Guard({ enabled: true, minimumFiles: 3 }, (paths) => {
      trippedBatches.push(paths);
    });

    expect(guard.recordDeletion("1.md")).toBe(true);
    expect(guard.recordDeletion("2.md")).toBe(true);
    expect(guard.recordDeletion("3.md")).toBe(false);
    expect(guard.state).toEqual({ status: "tripped", deletedPaths: ["1.md", "2.md", "3.md"] });
    expect(trippedBatches).toEqual([["1.md", "2.md", "3.md"]]);

    expect(guard.recordDeletion("4.md")).toBe(false);
    guard.bypass();
    expect(guard.recordDeletion("5.md")).toBe(true);
    guard.reset();
    expect(guard.state).toEqual({ status: "armed", recentDeletes: [] });
  });

  it("serialises concurrent flushes without overlapping batches and drops queued events when stopped mid-flush", async () => {
    const delivered: string[] = [];
    const firstEntered = Promise.withResolvers<null>();
    const firstGate = Promise.withResolvers<null>();
    const stopEntered = Promise.withResolvers<null>();
    const stopGate = Promise.withResolvers<null>();
    let inFlight = 0;
    let maxInFlight = 0;
    let scheduledTimers = 0;

    const queue = new EventQueue.Queue(
      async (event) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const label = event.kind === "rename" ? event.newPath : event.path;
        delivered.push(label);
        try {
          if (label === "a.md") {
            firstEntered.resolve(null);
            await firstGate.promise;
          }
          if (label === "c.md") {
            stopEntered.resolve(null);
            await stopGate.promise;
          }
        } finally {
          inFlight -= 1;
        }
      },
      () => {
        scheduledTimers += 1;
        return () => {};
      },
    );

    queue.enqueue({ kind: "upsert", path: "a.md" });
    expect(scheduledTimers).toBe(1);
    const firstFlush = queue.flush();
    await firstEntered.promise;
    queue.enqueue({ kind: "upsert", path: "b.md" });
    expect(scheduledTimers).toBe(1);
    const secondFlush = queue.flush();
    firstGate.resolve(null);
    await Promise.all([firstFlush, secondFlush]);

    expect(maxInFlight).toBe(1);
    expect(delivered).toEqual(["a.md", "b.md"]);

    queue.enqueue({ kind: "upsert", path: "c.md" });
    const stoppedFlush = queue.flush();
    await stopEntered.promise;
    queue.enqueue({ kind: "upsert", path: "d.md" });
    queue.stop();
    stopGate.resolve(null);
    await stoppedFlush;
    queue.enqueue({ kind: "upsert", path: "e.md" });
    await queue.flush();

    expect(delivered).toEqual(["a.md", "b.md", "c.md"]);
  });
});

describe("ConflictResolver and SyncEngine end-to-end workflows", () => {
  it("auto-merges non-overlapping concurrent edits using their common ancestor revision", async () => {
    const dbA = openMemoryStore("merge-a");
    const dbB = openMemoryStore("merge-b");
    try {
      const base = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\n";
      const localEdit = "Line 1 edited by A\nLine 2\nLine 3\nLine 4\nLine 5\n";
      const remoteEdit = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5 edited by B\n";
      const docId = await createConflictedPair(dbA, dbB, base, localEdit, remoteEdit, 2000, 3000);

      let promptCount = 0;
      const resolver = new Conflicts.Resolver(dbA, async () => {
        promptCount++;
        return await Promise.resolve({ kind: "cancel" });
      });

      const result = await resolver.resolve(docId, "auto-merge");
      expect(promptCount).toBe(0);
      expect(result.status).toBe("resolved");
      expect(await readText(dbA, docId)).toBe("Line 1 edited by A\nLine 2\nLine 3\nLine 4\nLine 5 edited by B\n");
      expect(await conflictsOf(dbA, docId)).toBeUndefined();
    } finally {
      await dbA.destroy();
      await dbB.destroy();
    }
  });

  it("prompts interactively under ask policy and applies keep-both without losing either revision", async () => {
    const dbA = openMemoryStore("ask-a");
    const dbB = openMemoryStore("ask-b");
    try {
      const docId = await createConflictedPair(dbA, dbB, "seed", "local body", "remote body", 2000, 3000);
      const resolver = new Conflicts.Resolver(
        dbA,
        async (ctx) =>
          await Promise.resolve({
            kind: "keep-both" as const,
            content: ctx.content.kind === "text" ? `${ctx.content.local}\n---\n${ctx.content.remote}` : "",
          }),
      );

      const result = await resolver.resolve(docId, "ask");
      expect(result.status).toBe("resolved");
      expect(await conflictsOf(dbA, docId)).toBeUndefined();
      const text = await readText(dbA, docId);
      expect(text).toContain("local body");
      expect(text).toContain("remote body");
    } finally {
      await dbA.destroy();
      await dbB.destroy();
    }
  });

  it("scans vault changes into LocalDB, reflects newer DB notes into the vault, and trips SyncGuard on bulk deletes", async () => {
    const db = openMemoryStore("engine-db");
    const vault = new MemoryVault();
    const states: Sync.State[] = [];
    const guardTrips: (readonly string[])[] = [];
    const settings = Settings.Stored.parse({
      isConfigured: true,
      couchDB_URI: "https://couch.example.test",
      couchDB_DBNAME: "vault",
      encrypt: false,
      syncGuardEnabled: true,
      syncGuardMinimumFiles: 2,
    });

    const notices: string[] = [];
    let cancelledTimers = 0;
    const engine = new Sync.Engine(
      {
        db,
        vault,
        logs: new Log.Store(),
        deviceId: "dev-test",
        transport: async () => await Promise.reject(new Error("Vault scans must not reach CouchDB.")),
        promptConflict: async () => await Promise.resolve({ kind: "cancel" }),
        onSyncGuardTripped: (paths) => {
          guardTrips.push(paths);
        },
        onStateChange: (state) => {
          states.push(state);
        },
        onNotice: (message) => {
          notices.push(message);
        },
        scheduleTimeout: () => () => {
          cancelledTimers++;
        },
      },
      settings,
    );

    try {
      vault.putText("Local.md", "from local vault", 10_000);
      await db.putFile({
        path: "Remote.md",
        ctime: 12_000,
        mtime: 12_000,
        size: 17,
        content: { kind: "text", text: "from remote store" },
      });

      const scan = await engine.scanVault();
      expect(scan).toEqual({ uploaded: 1, reflected: 1 });
      expect(vault.files.get("Remote.md")?.content).toEqual({ kind: "text", text: "from remote store" });
      expect(await db.findNote("Local.md")).not.toBeNull();

      engine.enqueueVaultEvent({ kind: "delete", path: "Local.md" });
      engine.enqueueVaultEvent({ kind: "delete", path: "Remote.md" });
      await engine.flushPendingVaultEvents();

      expect(guardTrips).toEqual([["Local.md", "Remote.md"]]);
      expect(engine.state).toEqual({ status: "paused", reason: "sync-guard" });
      expect(states.length).toBeGreaterThan(0);
      expect(notices).toEqual([]);
      expect(cancelledTimers).toBe(2);
    } finally {
      await engine.dispose();
      await db.destroy();
    }
  });

  it("flushes pending edits before background pause and keeps live sync running when foreground returns mid-pause", async () => {
    const db = openMemoryStore("bg-race");
    const vault = new MemoryVault();
    const settings = Settings.Stored.parse({
      isConfigured: true,
      couchDB_URI: "https://couch.example.test",
      couchDB_DBNAME: "vault",
      encrypt: false,
      keepReplicationActiveInBackground: false,
    });

    let liveStarts = 0;
    const readGate = Promise.withResolvers<null>();
    const baseRead = vault.readFile.bind(vault);
    const gatedVault = Object.assign(vault, {
      readFile: async (path: string) => {
        if (path === "Race.md") await readGate.promise;
        return await baseRead(path);
      },
    });

    const engine = new Sync.Engine(
      {
        db,
        vault: gatedVault,
        logs: new Log.Store(),
        deviceId: "dev-bg",
        transport: async () => await Promise.reject(new Error("CouchDB is unreachable in unit tests.")),
        promptConflict: async () => await Promise.resolve({ kind: "cancel" }),
        onSyncGuardTripped: () => {},
        onStateChange: (state) => {
          if (state.status === "live") liveStarts++;
        },
        onNotice: () => {},
        scheduleTimeout: () => () => {},
      },
      settings,
    );

    try {
      await engine.applySettings(settings);
      expect(liveStarts).toBe(1);

      vault.putText("BeforePause.md", "flushed edit", 2000);
      engine.enqueueVaultEvent({ kind: "upsert", path: "BeforePause.md" });
      await engine.pauseForBackground();
      expect(engine.state).toEqual({ status: "paused", reason: "background" });
      const flushed = await db.findNote("BeforePause.md");
      expect(flushed === null ? null : await db.readContent(flushed)).toEqual({ kind: "text", text: "flushed edit" });

      await engine.resumeFromBackground();
      expect(liveStarts).toBe(2);

      vault.putText("Race.md", "mid-pause edit", 3000);
      engine.enqueueVaultEvent({ kind: "upsert", path: "Race.md" });
      const pausing = engine.pauseForBackground();
      await engine.resumeFromBackground();
      readGate.resolve(null);
      await pausing;
      expect(engine.state.status).not.toBe("paused");
    } finally {
      await engine.dispose();
      await db.destroy();
    }
  });

  it("retries reflecting a pulled note once its missing chunk arrives in a later batch", async () => {
    const db = openMemoryStore("missing-chunk-retry");
    const vault = new MemoryVault();
    const guard = new SyncGuard.Guard({ enabled: false, minimumFiles: 20 }, () => {});
    const mirror = new Reflector.Mirror({
      db,
      vault,
      logs: new Log.Store(),
      guard,
      promptConflict: async () => await Promise.resolve({ kind: "cancel" }),
    });

    try {
      const note = {
        _id: "late.md",
        path: "Late.md",
        children: ["h:latechunk1"],
        ctime: 1000,
        mtime: 2000,
        size: 16,
        type: "plain" as const,
      };
      await db.pouch.put(note);

      await mirror.reflectPulled(note, "auto-merge");
      expect(vault.files.has("Late.md")).toBe(false);

      const written = vault.waitForWrite("Late.md", (content) => content.kind === "text");
      await db.pouch.put({ _id: "h:latechunk1", type: "leaf", data: "arrived in batch" });
      mirror.retryReady(["h:latechunk1"], "auto-merge");

      expect(await written).toEqual({ kind: "text", text: "arrived in batch" });
    } finally {
      await db.destroy();
    }
  });

  it.each([
    {
      label: "HTTP 401 PouchError",
      respond: () =>
        Response.json({ error: "unauthorized", reason: "Name or password is incorrect." }, { status: 401 }),
      expectedKind: "auth" as const,
    },
    {
      label: "HTTP 403 PouchError",
      respond: () =>
        Response.json({ error: "forbidden", reason: "You are not allowed to access this db." }, { status: 403 }),
      expectedKind: "auth" as const,
    },
    {
      label: "Electron net::ERR_INTERNET_DISCONNECTED",
      respond: async () => await Promise.reject(new Error("net::ERR_INTERNET_DISCONNECTED")),
      expectedKind: "network" as const,
    },
    {
      label: "Electron net::ERR_CONNECTION_TIMED_OUT",
      respond: async () => await Promise.reject(new Error("net::ERR_CONNECTION_TIMED_OUT")),
      expectedKind: "network" as const,
    },
    {
      label: "WebKit Load failed",
      respond: async () => await Promise.reject(new Error("Load failed")),
      expectedKind: "network" as const,
    },
    {
      label: "HTTP 502 gateway failure",
      respond: () => Response.json({ error: "bad_gateway", reason: "Bad Gateway" }, { status: 502 }),
      expectedKind: "network" as const,
    },
    {
      label: "HTTP 404 missing database",
      respond: () => Response.json({ error: "not_found", reason: "Database does not exist." }, { status: 404 }),
      expectedKind: "protocol" as const,
    },
  ])("classifies $label replication failures accurately", async ({ respond, expectedKind }) => {
    const db = openMemoryStore("error-kind");
    const logs = new Log.Store();
    const settings = Settings.Stored.parse({
      isConfigured: true,
      couchDB_URI: "https://couch.example.test",
      couchDB_DBNAME: "vault",
      encrypt: false,
    });
    const transport: Http.Transport = async (input) => {
      const url = input instanceof Request ? input.url : input;
      if (url.includes(CouchDoc.MILESTONE_ID)) {
        return Response.json({ error: "not_found", reason: "missing" }, { status: 404 });
      }
      return await respond();
    };
    const engine = new Sync.Engine(
      {
        db,
        vault: new MemoryVault(),
        logs,
        deviceId: "dev-err",
        transport,
        promptConflict: async () => await Promise.resolve({ kind: "cancel" }),
        onSyncGuardTripped: () => {},
        onStateChange: () => {},
        onNotice: () => {},
        scheduleTimeout: () => () => {},
      },
      settings,
    );

    try {
      const outcome = await engine.syncNow();
      expect(outcome.status).toBe("failed");
      if (outcome.status === "failed") expect(outcome.error.kind).toBe(expectedKind);
      expect(logs.list().some((entry) => entry.level === "error" && entry.message.includes(`(${expectedKind})`))).toBe(
        true,
      );
    } finally {
      await engine.dispose();
      await db.destroy();
    }
  });

  it("logs live startup failures with their classified error kind", async () => {
    const db = openMemoryStore("live-startup-error");
    const logs = new Log.Store();
    const settings = Settings.Stored.parse({
      isConfigured: true,
      couchDB_URI: "https://couch.example.test",
      couchDB_DBNAME: "vault",
      encrypt: false,
    });
    const engine = new Sync.Engine(
      {
        db,
        vault: new MemoryVault(),
        logs,
        deviceId: "dev-startup-err",
        transport: async () => await Promise.reject(new Error("net::ERR_NAME_NOT_RESOLVED")),
        promptConflict: async () => await Promise.resolve({ kind: "cancel" }),
        onSyncGuardTripped: () => {},
        onStateChange: () => {},
        onNotice: () => {},
        scheduleTimeout: () => () => {},
      },
      settings,
    );

    try {
      await engine.applySettings(settings);
      expect(engine.state.status).toBe("error");
      if (engine.state.status === "error") expect(engine.state.error.kind).toBe("network");
      expect(logs.list()).toEqual([
        expect.objectContaining({
          level: "error",
          message: "Live sync failed (network): net::ERR_NAME_NOT_RESOLVED",
        }),
      ]);
    } finally {
      await engine.dispose();
      await db.destroy();
    }
  });

  it("preserves SyncGuard, background pause, suspension, and disposal across settings updates and aborts", async () => {
    const db = openMemoryStore("engine-lifecycle");
    const vault = new MemoryVault();
    const base = Settings.Stored.parse({
      isConfigured: true,
      couchDB_URI: "https://couch.example.test",
      couchDB_DBNAME: "vault",
      encrypt: false,
      keepReplicationActiveInBackground: false,
      syncGuardEnabled: true,
      syncGuardMinimumFiles: 1,
    });
    let liveStarts = 0;
    const engine = new Sync.Engine(
      {
        db,
        vault,
        logs: new Log.Store(),
        deviceId: "dev-lifecycle",
        transport: async () => await Promise.reject(new Error("CouchDB unreachable")),
        promptConflict: async () => await Promise.resolve({ kind: "cancel" }),
        onSyncGuardTripped: () => {},
        onStateChange: (state) => {
          if (state.status === "live") liveStarts += 1;
        },
        onNotice: () => {},
        scheduleTimeout: () => () => {},
      },
      base,
    );

    try {
      await engine.applySettings(base);
      expect(liveStarts).toBe(1);

      await engine.pauseForBackground();
      expect(engine.state).toEqual({ status: "paused", reason: "background" });

      await engine.applySettings({ ...base, showVerboseLog: true });
      expect(engine.state).toEqual({ status: "paused", reason: "background" });
      expect(liveStarts).toBe(1);

      await engine.resumeFromBackground();
      expect(liveStarts).toBe(2);

      engine.enqueueVaultEvent({ kind: "delete", path: "Gone.md" });
      await engine.flushPendingVaultEvents();
      expect(engine.state).toEqual({ status: "paused", reason: "sync-guard" });

      await engine.applySettings({ ...base, showVerboseLog: false });
      expect(engine.state).toEqual({ status: "paused", reason: "sync-guard" });
      expect(liveStarts).toBe(2);

      await engine.resumeAfterSyncGuard();
      expect(liveStarts).toBe(3);

      await engine.applySettings({ ...base, suspended: true });
      expect(engine.state).toEqual({ status: "paused", reason: "suspended" });
      await engine.abortActiveSync();
      expect(engine.state).toEqual({ status: "paused", reason: "suspended" });

      await engine.dispose();
      await engine.applySettings(base);
      expect(await engine.syncNow()).toEqual({ status: "cancelled" });
      expect(liveStarts).toBe(3);
    } finally {
      await engine.dispose();
      await db.destroy();
    }
  });

  it("serialises concurrent conflict prompts for the same note and discards stale reflections after clear", async () => {
    const dbA = openMemoryStore("reflect-a");
    const dbB = openMemoryStore("reflect-b");
    const vault = new MemoryVault();
    const promptEntered = Promise.withResolvers<null>();
    const promptGate = Promise.withResolvers<Conflicts.Choice>();
    let promptCalls = 0;
    const mirror = new Reflector.Mirror({
      db: dbA,
      vault,
      logs: new Log.Store(),
      guard: new SyncGuard.Guard({ enabled: false, minimumFiles: 20 }, () => {}),
      promptConflict: async () => {
        promptCalls += 1;
        promptEntered.resolve(null);
        return await promptGate.promise;
      },
    });

    try {
      const docId = await createConflictedPair(dbA, dbB, "seed", "local v1", "remote v1", 2000, 3000);
      const note = await dbA.getNote(docId);
      expect(note).not.toBeNull();
      if (note === null) return;

      const first = mirror.reflectPulled(note, "ask");
      const second = mirror.reflectPulled(note, "ask");
      await promptEntered.promise;
      expect(promptCalls).toBe(1);

      promptGate.resolve({ kind: "keep-local" });
      await Promise.all([first, second]);
      expect(promptCalls).toBe(1);
      expect(vault.files.get("shared.md")?.content).toEqual({ kind: "text", text: "local v1" });

      const staleVault = new MemoryVault();
      const staleEntered = Promise.withResolvers<null>();
      const staleGate = Promise.withResolvers<null>();
      const baseIsIgnored = staleVault.isIgnored.bind(staleVault);
      const gatedVault = Object.assign(staleVault, {
        isIgnored: async (path: string) => {
          staleEntered.resolve(null);
          await staleGate.promise;
          return await baseIsIgnored(path);
        },
      });
      const staleMirror = new Reflector.Mirror({
        db: dbA,
        vault: gatedVault,
        logs: new Log.Store(),
        guard: new SyncGuard.Guard({ enabled: false, minimumFiles: 20 }, () => {}),
        promptConflict: async () => await Promise.resolve({ kind: "cancel" }),
      });

      const inFlight = staleMirror.reflectPulled(note, "newer");
      await staleEntered.promise;
      staleMirror.clear();
      staleGate.resolve(null);
      await inFlight;
      expect(staleVault.files.has("shared.md")).toBe(false);
    } finally {
      await dbA.destroy();
      await dbB.destroy();
    }
  });
});
