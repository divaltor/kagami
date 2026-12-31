import { describe, expect, it } from "bun:test";
import MemoryAdapter from "pouchdb-adapter-memory";
import { Cipher } from "@/crypto/cipher";
import { DocCodec } from "@/crypto/doc-codec";
import { SetupUri } from "@/crypto/setup-uri";
import { Bytes } from "@/domain/bytes";
import { CouchDoc } from "@/domain/couch-doc";
import { Settings } from "@/domain/settings";
import { LocalDb } from "@/storage/local-db";
import { Pouch } from "@/storage/pouchdb";
import { Conflicts } from "@/sync/conflicts";
import { Log } from "@/sync/log";
import { Sync } from "@/sync/sync";
import type { Http } from "@/couchdb/http";
import { CouchRemote } from "@/couchdb/remote";
import { Replication } from "@/couchdb/replication";
import { ServerConfig } from "@/couchdb/server-config";
import { MemoryVault } from "@test/fixtures/memory-vault";

Pouch.plugin(MemoryAdapter);
const transport: Http.Transport = async (input, init) => await fetch(input, init);

interface CouchEnv {
  readonly uri: string;
  readonly username: string;
  readonly password: string;
}

function readCouchEnv(): CouchEnv {
  const uri = process.env.hostname?.trim();
  const username = process.env.username?.trim();
  const password = process.env.password?.trim();
  if (uri === undefined || uri.length === 0 || username === undefined || password === undefined) {
    throw new Error("Live CouchDB integration tests require hostname, username, and password env vars.");
  }
  return { uri: Settings.serverUrl(Settings.Stored.parse({ couchDB_URI: uri })), username, password };
}

function makeSettings(env: CouchEnv, dbName: string, overrides: Partial<Settings.Info> = {}): Settings.Info {
  return Settings.Stored.parse({
    isConfigured: true,
    couchDB_URI: env.uri,
    couchDB_USER: env.username,
    couchDB_PASSWORD: env.password,
    couchDB_DBNAME: dbName,
    useRequestAPI: false,
    encrypt: true,
    passphrase: "integration-hkdf-passphrase",
    usePathObfuscation: true,
    acceptUnencryptedContent: false,
    syncMode: "manual",
    ...overrides,
  });
}

let dbCounter = 0;

function openLocalMemoryDb(label: string, settings: Settings.Info): LocalDb.Store {
  dbCounter++;
  const pouch = Pouch.open(`kagami-it-local-${label}-${dbCounter}-${crypto.randomUUID()}`, { adapter: "memory" });
  return new LocalDb.Store(() => pouch, { ...LocalDb.config(settings), maxPieceSize: 128 });
}

function server(settings: Settings.Info): CouchRemote.Server {
  return new CouchRemote.Server(settings, transport);
}

function uniqueRemoteDbName(label: string): string {
  return `kagami_it_${label}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

async function createRemoteDb(settings: Settings.Info): Promise<void> {
  const result = await server(settings).test({ create: true });
  if (!result.ok) throw new Error(`Failed to create remote test DB: ${result.message}`);
}

async function deleteRemoteDb(settings: Settings.Info): Promise<void> {
  await server(settings).fetch(Settings.databaseUrl(settings), { method: "DELETE" });
}

interface SyncRecorder {
  readonly callbacks: Replication.Callbacks;
  readonly pulled: CouchDoc.Note[];
  readonly errors: Replication.Failure[];
}

function makeSyncRecorder(): SyncRecorder {
  const pulled: CouchDoc.Note[] = [];
  const errors: Replication.Failure[] = [];
  let totalTransferred = 0;
  return {
    pulled,
    errors,
    callbacks: {
      onPulled: (docs) => {
        pulled.push(...docs);
      },
      onProgress: (sent, received) => {
        totalTransferred = sent + received;
      },
      onError: (error) => {
        if (totalTransferred >= 0) errors.push(error);
      },
    },
  };
}

async function assertSyncCompleted(
  replicator: Replication.Runner,
  db: LocalDb.Store,
  settings: Settings.Info,
  deviceId: string,
): Promise<CouchDoc.Note[]> {
  const recorder = makeSyncRecorder();
  const outcome = await replicator.run("sync", db.pouch, server(settings), deviceId, recorder.callbacks);
  expect(outcome.status).toBe("completed");
  expect(recorder.errors).toEqual([]);
  return recorder.pulled;
}

describe("CouchDB connectivity, configuration, and lock enforcement", () => {
  it("tests connectivity, auto-creates a missing database, and validates server configuration", async () => {
    const env = readCouchEnv();
    const settings = makeSettings(env, uniqueRemoteDbName("conn"));
    try {
      const missing = await server(settings).test({ create: false });
      expect(missing.ok).toBe(false);

      const created = await server(settings).test({ create: true });
      expect(created).toEqual({ ok: true, docCount: 0 });

      const initialChecks = await ServerConfig.check(server(settings));
      if (initialChecks.kind !== "checked") throw new Error(initialChecks.message);
      expect(initialChecks.items.length).toBeGreaterThan(0);
      if (initialChecks.items.some((item) => !item.ok)) {
        expect(await ServerConfig.fix(server(settings), initialChecks.items)).toBeGreaterThan(0);
      }
      const afterChecks = await ServerConfig.check(server(settings));
      expect(afterChecks.kind === "checked" && afterChecks.items.every((item) => item.ok)).toBe(true);
    } finally {
      await deleteRemoteDb(settings);
    }
  });

  it("enforces remote lock milestones for unaccepted devices while allowing the locking device", async () => {
    const env = readCouchEnv();
    const settings = makeSettings(env, uniqueRemoteDbName("lock"), { encrypt: false });
    const dbOwner = openLocalMemoryDb("owner", settings);
    const dbOther = openLocalMemoryDb("other", settings);
    const repOwner = new Replication.Runner();
    const repOther = new Replication.Runner();

    try {
      await createRemoteDb(settings);
      const session = await server(settings).connect();
      try {
        await CouchRemote.setLock(session.pouch, true, "device-owner");
      } finally {
        await session.close();
      }

      const otherOutcome = await repOther.run(
        "sync",
        dbOther.pouch,
        server(settings),
        "device-other",
        makeSyncRecorder().callbacks,
      );
      expect(otherOutcome).toEqual({ status: "locked" });

      await assertSyncCompleted(repOwner, dbOwner, settings, "device-owner");
    } finally {
      await repOwner.stop();
      await repOther.stop();
      await dbOwner.destroy();
      await dbOther.destroy();
      await deleteRemoteDb(settings);
    }
  });
});

describe("CouchDB HKDF/v3 replication", () => {
  it("replicates HKDF/v3 encrypted text and binary files between two devices without plaintext on CouchDB", async () => {
    const env = readCouchEnv();
    const settings = makeSettings(env, uniqueRemoteDbName("hkdf"));
    const dbA = openLocalMemoryDb("a", settings);
    const dbB = openLocalMemoryDb("b", settings);
    const repA = new Replication.Runner();
    const repB = new Replication.Runner();

    try {
      await createRemoteDb(settings);
      const secretText = "Confidential note paragraph 1\n\nConfidential note paragraph 2\n";
      const binaryBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 255, 42]);

      await dbA.putFile({
        path: "Secret/Plan.md",
        ctime: 1000,
        mtime: 2000,
        size: secretText.length,
        content: { kind: "text", text: secretText },
      });
      await dbA.putFile({
        path: "Secret/badge.png",
        ctime: 1000,
        mtime: 2100,
        size: binaryBytes.byteLength,
        content: { kind: "binary", bytes: binaryBytes },
      });

      await assertSyncCompleted(repA, dbA, settings, "device-a");

      const allDocsRes = await server(settings).fetch(
        `${env.uri}/${settings.couchDB_DBNAME}/_all_docs?include_docs=true`,
        {
          method: "GET",
        },
      );
      expect(allDocsRes.ok).toBe(true);
      const rawServerBody = await allDocsRes.text();
      expect(rawServerBody).not.toContain("Confidential note");
      expect(rawServerBody).not.toContain("Secret/Plan.md");
      expect(rawServerBody).toContain("%=");

      const pulledNotes = await assertSyncCompleted(repB, dbB, settings, "device-b");
      expect(pulledNotes.length).toBeGreaterThanOrEqual(2);

      const noteB = await dbB.findNote("Secret/Plan.md");
      expect(noteB).not.toBeNull();
      if (noteB === null) return;
      expect(await dbB.readContent(noteB)).toEqual({ kind: "text", text: secretText });

      const binB = await dbB.findNote("Secret/badge.png");
      expect(binB).not.toBeNull();
      if (binB === null) return;
      const binContent = await dbB.readContent(binB);
      expect(binContent.kind).toBe("binary");
      if (binContent.kind !== "binary") return;
      expect([...binContent.bytes]).toEqual([...binaryBytes]);
    } finally {
      await repA.stop();
      await repB.stop();
      await dbA.destroy();
      await dbB.destroy();
      await deleteRemoteDb(settings);
    }
  });
});

describe("CouchDB E2EE security guard", () => {
  it("refuses unencrypted chunks pulled from CouchDB when E2EE is enabled", async () => {
    const env = readCouchEnv();
    const settings = makeSettings(env, uniqueRemoteDbName("reject-plain"));
    const db = openLocalMemoryDb("e2ee-guard", settings);
    const rep = new Replication.Runner();

    try {
      await createRemoteDb(settings);
      const putRes = await server(settings).fetch(`${env.uri}/${settings.couchDB_DBNAME}/h%3Acleartext_attack`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ _id: "h:cleartext_attack", type: "leaf", data: "unencrypted-body" }),
      });
      expect(putRes.ok).toBe(true);

      const outcome = await rep.run("sync", db.pouch, server(settings), "device-guard", makeSyncRecorder().callbacks);
      expect(outcome.status).toBe("failed");
      if (outcome.status !== "failed") return;
      expect(outcome.error.kind).toBe("crypto");
      expect(outcome.error.message).toContain("unencrypted chunk");
    } finally {
      await rep.stop();
      await db.destroy();
      await deleteRemoteDb(settings);
    }
  });
});

describe("CouchDB MVCC conflicts and garbage collection", () => {
  it("propagates MVCC conflicts via CouchDB, auto-merges them, and reclaims unreachable chunks", async () => {
    const env = readCouchEnv();
    const settings = makeSettings(env, uniqueRemoteDbName("conflict-gc"), { encrypt: false });
    const dbA = openLocalMemoryDb("merge-a", settings);
    const dbB = openLocalMemoryDb("merge-b", settings);
    const repA = new Replication.Runner();
    const repB = new Replication.Runner();

    try {
      await createRemoteDb(settings);
      const seed = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\n";
      const seeded = await dbA.putFile({
        path: "Shared.md",
        ctime: 1000,
        mtime: 1000,
        size: seed.length,
        content: { kind: "text", text: seed },
      });
      await assertSyncCompleted(repA, dbA, settings, "dev-a");
      await assertSyncCompleted(repB, dbB, settings, "dev-b");

      const editA = "Line 1 from A\nLine 2\nLine 3\nLine 4\nLine 5\n";
      const editB = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5 from B\n";
      await dbA.putFile({
        path: "Shared.md",
        ctime: 1000,
        mtime: 2000,
        size: editA.length,
        content: { kind: "text", text: editA },
      });
      await dbB.putFile({
        path: "Shared.md",
        ctime: 1000,
        mtime: 2500,
        size: editB.length,
        content: { kind: "text", text: editB },
      });

      await assertSyncCompleted(repA, dbA, settings, "dev-a");
      await assertSyncCompleted(repB, dbB, settings, "dev-b");
      await assertSyncCompleted(repA, dbA, settings, "dev-a");

      const resolver = new Conflicts.Resolver(dbA, async () => await Promise.resolve({ kind: "cancel" }));
      const resolved = await resolver.resolve(seeded.id, "auto-merge");
      expect(resolved.status).toBe("resolved");
      const merged = await dbA.getNote(seeded.id);
      if (merged === null) throw new Error("Merged note is missing.");
      expect(await dbA.readContent(merged)).toEqual({
        kind: "text",
        text: "Line 1 from A\nLine 2\nLine 3\nLine 4\nLine 5 from B\n",
      });

      await assertSyncCompleted(repA, dbA, settings, "dev-a");

      const session = await server(settings).connect();
      try {
        expect(await CouchRemote.reclaimChunks(session.pouch)).toBeGreaterThanOrEqual(1);
      } finally {
        await session.close();
      }
    } finally {
      await repA.stop();
      await repB.stop();
      await dbA.destroy();
      await dbB.destroy();
      await deleteRemoteDb(settings);
    }
  });
});

describe("Sync engine rebuild from CouchDB", () => {
  it("keeps the local database usable after downloading everything from the server", async () => {
    const env = readCouchEnv();
    const settings = makeSettings(env, uniqueRemoteDbName("rebuild"));
    const source = openLocalMemoryDb("rebuild-source", settings);
    const repSource = new Replication.Runner();
    const db = new LocalDb.Store(
      () => Pouch.open(`kagami-it-rebuild-${crypto.randomUUID()}`, { adapter: "memory" }),
      LocalDb.config(settings),
    );
    const vault = new MemoryVault();
    const events: string[] = [];
    vault.putText("Local only.md", "kept on this device", 5000);
    const engine = new Sync.Engine(
      {
        db,
        vault,
        logs: new Log.Store(),
        deviceId: "device-rebuild",
        transport,
        promptConflict: async () => await Promise.resolve({ kind: "cancel" }),
        onSyncGuardTripped: (paths) => {
          events.push(`guard: ${paths.join(", ")}`);
        },
        onStateChange: () => {},
        onNotice: (message) => {
          events.push(`notice: ${message}`);
        },
        scheduleTimeout: () => () => {},
        scheduleInterval: () => () => {},
      },
      settings,
    );

    try {
      await createRemoteDb(settings);
      const text = "Downloaded from the server\n";
      await source.putFile({
        path: "Remote.md",
        ctime: 1000,
        mtime: 2000,
        size: text.length,
        content: { kind: "text", text },
      });
      await assertSyncCompleted(repSource, source, settings, "device-source");

      const outcome = await engine.rebuild("pull");

      expect(outcome.status).toBe("completed");
      expect(engine.state).toEqual({ status: "idle" });
      expect(events).toEqual([]);
      expect(vault.files.get("Remote.md")?.content).toEqual({ kind: "text", text });
      const stored = await db.findNote("Local only.md");
      expect(stored === null ? null : await db.readContent(stored)).toEqual({
        kind: "text",
        text: "kept on this device",
      });
    } finally {
      await engine.dispose();
      await repSource.stop();
      await db.destroy();
      await source.destroy();
      await deleteRemoteDb(settings);
    }
  });

  it("onboards a second device end-to-end from a QR Setup URI protocol payload and pulls encrypted files", async () => {
    const env = readCouchEnv();
    const deviceASettings = makeSettings(env, uniqueRemoteDbName("qr-e2e"), { syncMode: "manual" });
    const dbA = openLocalMemoryDb("qr-a", deviceASettings);
    const repA = new Replication.Runner();
    const dbB = new LocalDb.Store(
      () => Pouch.open(`kagami-it-qr-b-${crypto.randomUUID()}`, { adapter: "memory" }),
      LocalDb.config(Settings.DEFAULT),
    );
    const vaultB = new MemoryVault();
    const engineB = new Sync.Engine(
      {
        db: dbB,
        vault: vaultB,
        logs: new Log.Store(),
        deviceId: "device-mobile",
        transport,
        promptConflict: async () => await Promise.resolve({ kind: "cancel" }),
        onSyncGuardTripped: () => {},
        onStateChange: () => {},
        onNotice: () => {},
        scheduleTimeout: () => () => {},
        scheduleInterval: () => () => {},
      },
      Settings.DEFAULT,
    );

    try {
      await createRemoteDb(deviceASettings);
      const noteText = "Synced to mobile via QR Setup URI\n";
      const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
      await dbA.putFile({
        path: "Mobile/Welcome.md",
        ctime: 1000,
        mtime: 2000,
        size: noteText.length,
        content: { kind: "text", text: noteText },
      });
      await dbA.putFile({
        path: "Mobile/icon.png",
        ctime: 1000,
        mtime: 2100,
        size: imageBytes.byteLength,
        content: { kind: "binary", bytes: imageBytes },
      });
      await assertSyncCompleted(repA, dbA, deviceASettings, "device-desktop");

      const saltRes = await server(deviceASettings).fetch(
        `${env.uri}/${deviceASettings.couchDB_DBNAME}/${CouchDoc.SYNC_PARAMS_ID}`,
        { method: "GET" },
      );
      expect(saltRes.ok).toBe(true);

      const nowMs = Date.UTC(2026, 6, 10, 12, 0, 0);
      const encoded = await SetupUri.encode(deviceASettings, "qr-transfer-secret", nowMs);
      const protocolParam = new URL(encoded.uri).searchParams.get("settings");
      expect(protocolParam?.startsWith(Cipher.SALTED_PREFIX)).toBe(true);

      const deviceBSettings = await SetupUri.decodePayload(protocolParam ?? "", "qr-transfer-secret", nowMs + 5000);
      expect(deviceBSettings.passphrase).toBe(deviceASettings.passphrase);
      expect(deviceBSettings.couchDB_PASSWORD).toBe(deviceASettings.couchDB_PASSWORD);

      engineB.configure(deviceBSettings);
      const outcome = await engineB.rebuild("pull");
      expect(outcome.status).toBe("completed");
      await engineB.applySettings(deviceBSettings);

      expect(vaultB.files.get("Mobile/Welcome.md")?.content).toEqual({ kind: "text", text: noteText });
      const pulledBinary = vaultB.files.get("Mobile/icon.png")?.content;
      expect(pulledBinary?.kind).toBe("binary");
      if (pulledBinary?.kind === "binary") expect([...pulledBinary.bytes]).toEqual([...imageBytes]);
    } finally {
      await engineB.dispose();
      await repA.stop();
      await dbA.destroy();
      await dbB.destroy();
      await deleteRemoteDb(deviceASettings);
    }
  });

  it("prefers LiveSync _local/obsidian_livesync_sync_parameters salt over stray sync-parameters and falls back when absent", async () => {
    const env = readCouchEnv();
    const liveSyncSettings = makeSettings(env, uniqueRemoteDbName("livesync-salt"));
    const legacyKagamiSettings = makeSettings(env, uniqueRemoteDbName("legacy-salt"));
    const dbLiveSync = openLocalMemoryDb("livesync-pull", liveSyncSettings);
    const dbLegacy = openLocalMemoryDb("legacy-pull", legacyKagamiSettings);
    const repLiveSync = new Replication.Runner();
    const repLegacy = new Replication.Runner();

    const seedEncryptedRemote = async (
      targetSettings: Settings.Info,
      saltDocId: string,
      saltByte: number,
      strayDocId: string | null,
    ) => {
      await createRemoteDb(targetSettings);
      const salt = new Uint8Array(new ArrayBuffer(32));
      salt.fill(saltByte);
      const putDoc = async (docId: string, doc: CouchDoc.Any) => {
        const res = await server(targetSettings).fetch(`${env.uri}/${targetSettings.couchDB_DBNAME}/${docId}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(doc),
        });
        if (!res.ok) throw new Error(`Failed to seed ${docId}: HTTP ${res.status}`);
      };
      await putDoc(saltDocId, {
        _id: saltDocId,
        type: "sync-parameters",
        protocolVersion: 2,
        pbkdf2salt: Bytes.toBase64(salt),
      });
      if (strayDocId !== null) {
        const straySalt = new Uint8Array(new ArrayBuffer(32));
        straySalt.fill(saltByte + 1);
        await putDoc(strayDocId, {
          _id: strayDocId,
          type: "sync-parameters",
          protocolVersion: 3,
          pbkdf2salt: Bytes.toBase64(straySalt),
        });
      }
      const codec: DocCodec.Options = {
        passphrase: targetSettings.passphrase,
        salt,
        acceptUnencryptedContent: false,
      };
      const chunk = await DocCodec.encode(
        { _id: "h:+seedchunk01", type: "leaf", data: "Encrypted with server PBKDF2 salt" },
        codec,
      );
      const note = await DocCodec.encode(
        {
          _id: "f:0123456789abcdef",
          path: "LiveSync/Note.md",
          children: ["h:+seedchunk01"],
          ctime: 1000,
          mtime: 2000,
          size: 33,
          type: "plain",
        },
        codec,
      );
      await putDoc(encodeURIComponent(chunk._id), chunk);
      await putDoc(encodeURIComponent(note._id), note);
    };

    try {
      await seedEncryptedRemote(liveSyncSettings, CouchDoc.SYNC_PARAMS_ID, 42, CouchDoc.LEGACY_SYNC_PARAMS_ID);
      const liveSyncOutcome = await repLiveSync.run(
        "pull",
        dbLiveSync.pouch,
        server(liveSyncSettings),
        "device-livesync",
        makeSyncRecorder().callbacks,
      );
      expect(liveSyncOutcome.status).toBe("completed");
      const liveSyncNote = await dbLiveSync.getNote("f:0123456789abcdef");
      expect(liveSyncNote?.path).toBe("LiveSync/Note.md");
      expect(liveSyncNote === null ? null : await dbLiveSync.readContent(liveSyncNote)).toEqual({
        kind: "text",
        text: "Encrypted with server PBKDF2 salt",
      });

      await seedEncryptedRemote(legacyKagamiSettings, CouchDoc.LEGACY_SYNC_PARAMS_ID, 77, null);
      const legacyOutcome = await repLegacy.run(
        "pull",
        dbLegacy.pouch,
        server(legacyKagamiSettings),
        "device-legacy",
        makeSyncRecorder().callbacks,
      );
      expect(legacyOutcome.status).toBe("completed");
      const legacyNote = await dbLegacy.getNote("f:0123456789abcdef");
      expect(legacyNote?.path).toBe("LiveSync/Note.md");
      expect(legacyNote === null ? null : await dbLegacy.readContent(legacyNote)).toEqual({
        kind: "text",
        text: "Encrypted with server PBKDF2 salt",
      });
    } finally {
      await repLiveSync.stop();
      await repLegacy.stop();
      await dbLiveSync.destroy();
      await dbLegacy.destroy();
      await deleteRemoteDb(liveSyncSettings);
      await deleteRemoteDb(legacyKagamiSettings);
    }
  });
});

interface LiveHarness {
  readonly db: LocalDb.Store;
  readonly vault: MemoryVault;
  readonly logs: Log.Store;
  readonly engine: Sync.Engine;
  readonly waitForState: (match: (state: Sync.State) => boolean) => Promise<Sync.State>;
}

function createLiveHarness(
  label: string,
  settings: Settings.Info,
  customTransport: Http.Transport = transport,
): LiveHarness {
  const db = new LocalDb.Store(
    () => Pouch.open(`kagami-it-live-${label}-${crypto.randomUUID()}`, { adapter: "memory" }),
    LocalDb.config(settings),
  );
  const vault = new MemoryVault();
  const logs = new Log.Store();
  const listeners = new Set<(state: Sync.State) => void>();
  let latest: Sync.State = { status: "unconfigured" };
  const engine = new Sync.Engine(
    {
      db,
      vault,
      logs,
      deviceId: `device-${label}`,
      transport: customTransport,
      promptConflict: async () => await Promise.resolve({ kind: "cancel" }),
      onSyncGuardTripped: () => {},
      onStateChange: (state) => {
        latest = state;
        for (const listener of listeners) listener(state);
      },
      onNotice: () => {},
      scheduleTimeout: (task, ms) => {
        const handle = setTimeout(task, ms);
        return () => {
          clearTimeout(handle);
        };
      },
      scheduleInterval: () => () => {},
    },
    settings,
  );
  const waitForState = async (match: (state: Sync.State) => boolean): Promise<Sync.State> => {
    if (match(latest)) return latest;
    return await new Promise((resolve) => {
      const listener = (state: Sync.State) => {
        if (!match(state)) return;
        listeners.delete(listener);
        resolve(state);
      };
      listeners.add(listener);
    });
  };
  return { db, vault, logs, engine, waitForState };
}

describe("Live sync lifecycle, error reporting, and out-of-order chunks", () => {
  it("keeps live sync active after syncNow and after rebuild so subsequent remote edits propagate", async () => {
    const env = readCouchEnv();
    const settings = makeSettings(env, uniqueRemoteDbName("live-lifecycle"), { syncMode: "live" });
    const desktop = createLiveHarness("desktop", settings);
    const mobile = createLiveHarness("mobile", settings);

    try {
      await createRemoteDb(settings);
      desktop.vault.putText("Weekly/53 Decisions.md", "- [ ] Goal 1\n", 1000);
      await desktop.engine.applySettings(settings);
      await desktop.engine.scanVault();

      const syncOutcome = await desktop.engine.syncNow();
      expect(syncOutcome.status).toBe("completed");
      expect(desktop.engine.state.status).toBe("live");

      const rebuildOutcome = await mobile.engine.rebuild("pull");
      expect(rebuildOutcome.status).toBe("completed");
      expect(mobile.engine.state.status).toBe("live");
      expect(mobile.vault.files.get("Weekly/53 Decisions.md")?.content).toEqual({
        kind: "text",
        text: "- [ ] Goal 1\n",
      });

      const desktopUpdated = desktop.vault.waitForWrite(
        "Weekly/53 Decisions.md",
        (content) => content.kind === "text" && content.text.includes("Goal 2"),
      );
      mobile.vault.putText("Weekly/53 Decisions.md", "- [ ] Goal 1\n- [ ] Goal 2\n", 5000);
      mobile.engine.enqueueVaultEvent({ kind: "upsert", path: "Weekly/53 Decisions.md" });
      await mobile.engine.flushPendingVaultEvents();

      expect(await desktopUpdated).toEqual({ kind: "text", text: "- [ ] Goal 1\n- [ ] Goal 2\n" });
    } finally {
      await desktop.engine.dispose();
      await mobile.engine.dispose();
      await desktop.db.destroy();
      await mobile.db.destroy();
      await deleteRemoteDb(settings);
    }
  });

  it("surfaces transient HTTP failures with automatic recovery and halts on fatal E2EE errors in live mode", async () => {
    const env = readCouchEnv();
    const recoverySettings = makeSettings(env, uniqueRemoteDbName("live-recover"), {
      syncMode: "live",
      encrypt: false,
    });
    let injected503 = false;
    const flakyTransport: Http.Transport = async (input, init) => {
      const url = input instanceof Request ? input.url : input;
      if (!injected503 && url.includes("feed=longpoll")) {
        injected503 = true;
        return Response.json({ error: "unavailable", reason: "proxy timeout" }, { status: 503 });
      }
      return await transport(input, init);
    };
    const receiver = createLiveHarness("recover", recoverySettings, flakyTransport);
    const sender = createLiveHarness("sender", recoverySettings);

    const cryptoSettings = makeSettings(env, uniqueRemoteDbName("live-crypto"), { syncMode: "live" });
    const guarded = createLiveHarness("crypto", cryptoSettings);

    try {
      await createRemoteDb(recoverySettings);
      const sawError = receiver.waitForState((state) => state.status === "error");
      await receiver.engine.applySettings(recoverySettings);
      const errorState = await sawError;
      expect(errorState.status).toBe("error");

      const recovered = receiver.waitForState((state) => state.status === "live");
      const liveState = await recovered;
      expect(liveState.status).toBe("live");

      const receivedAfterRecovery = receiver.vault.waitForWrite(
        "Recovered.md",
        (content) => content.kind === "text" && content.text === "back online",
      );
      await sender.engine.applySettings(recoverySettings);
      sender.vault.putText("Recovered.md", "back online", 4000);
      sender.engine.enqueueVaultEvent({ kind: "upsert", path: "Recovered.md" });
      await sender.engine.flushPendingVaultEvents();
      expect(await receivedAfterRecovery).toEqual({ kind: "text", text: "back online" });

      await createRemoteDb(cryptoSettings);
      const sawCryptoError = guarded.waitForState((state) => state.status === "error" && state.error.kind === "crypto");
      await guarded.engine.applySettings(cryptoSettings);
      const putRes = await server(cryptoSettings).fetch(
        `${env.uri}/${cryptoSettings.couchDB_DBNAME}/h%3Aplaintext_live`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ _id: "h:plaintext_live", type: "leaf", data: "cleartext" }),
        },
      );
      expect(putRes.ok).toBe(true);
      const cryptoState = await sawCryptoError;
      expect(cryptoState.status).toBe("error");
      if (cryptoState.status === "error") expect(cryptoState.error.kind).toBe("crypto");
    } finally {
      await receiver.engine.dispose();
      await sender.engine.dispose();
      await guarded.engine.dispose();
      await receiver.db.destroy();
      await sender.db.destroy();
      await guarded.db.destroy();
      await deleteRemoteDb(recoverySettings);
      await deleteRemoteDb(cryptoSettings);
    }
  });

  it("reflects a pulled note in live mode once its missing chunk arrives in a later remote write", async () => {
    const env = readCouchEnv();
    const settings = makeSettings(env, uniqueRemoteDbName("live-late-chunk"), {
      syncMode: "live",
      encrypt: false,
    });
    const device = createLiveHarness("late-chunk", settings);

    try {
      await createRemoteDb(settings);
      const pulledNote = device.waitForState((state) => state.status === "live" && state.received >= 1);
      await device.engine.applySettings(settings);

      const noteRes = await server(settings).fetch(`${env.uri}/${settings.couchDB_DBNAME}/ordered.md`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          _id: "ordered.md",
          path: "Ordered.md",
          children: ["h:latechunk01"],
          ctime: 1000,
          mtime: 2000,
          size: 15,
          type: "plain",
        }),
      });
      expect(noteRes.ok).toBe(true);
      await pulledNote;
      expect(device.vault.files.has("Ordered.md")).toBe(false);

      const reflected = device.vault.waitForWrite("Ordered.md", (content) => content.kind === "text");
      const chunkRes = await server(settings).fetch(`${env.uri}/${settings.couchDB_DBNAME}/h%3Alatechunk01`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ _id: "h:latechunk01", type: "leaf", data: "arrived second!" }),
      });
      expect(chunkRes.ok).toBe(true);
      expect(await reflected).toEqual({ kind: "text", text: "arrived second!" });
    } finally {
      await device.engine.dispose();
      await device.db.destroy();
      await deleteRemoteDb(settings);
    }
  });
});
