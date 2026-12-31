import { describe, expect, it } from "bun:test";
import MemoryAdapter from "pouchdb-adapter-memory";
import { parseSettings, stripTrailingSlashes } from "@/domain/settings";
import type { KagamiSettings } from "@/domain/settings";
import type { CouchDoc, NoteDoc, SyncError } from "@/domain/types";
import { LocalDB } from "@/storage/local-db";
import type { LocalDbConfig } from "@/storage/local-db";
import { PouchDB } from "@/storage/pouchdb";
import { ConflictResolver } from "@/sync/conflicts";
import {
  checkCouchServerConfig,
  createRemoteFetch,
  fixCouchServerConfig,
  openConfiguredRemotePouch,
  reclaimUnreachableChunks,
  testCouchConnection,
  writeRemoteLockState,
} from "./client";
import { setRequestApiTransport } from "./fetch";
import { CouchReplicator } from "./replicator";
import type { ReplicatorCallbacks } from "./replicator";

PouchDB.plugin(MemoryAdapter);
setRequestApiTransport(async (input, init) => await fetch(input, init));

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
  return { uri: stripTrailingSlashes(uri), username, password };
}

function makeSettings(env: CouchEnv, dbName: string, overrides: Partial<KagamiSettings> = {}): KagamiSettings {
  return parseSettings({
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

function makeLocalDbConfig(settings: KagamiSettings): LocalDbConfig {
  if (!settings.encrypt) {
    return { encryption: { kind: "none" }, caseSensitive: false, maxPieceSize: 128, minChunkSize: 20 };
  }
  return {
    encryption: {
      kind: "hkdf",
      passphrase: settings.passphrase,
      obfuscatePaths: settings.usePathObfuscation,
      acceptUnencryptedContent: settings.acceptUnencryptedContent,
    },
    caseSensitive: false,
    maxPieceSize: 128,
    minChunkSize: 20,
  };
}

let dbCounter = 0;

function openLocalMemoryDb(label: string): LocalDB {
  dbCounter++;
  const pouch = new PouchDB<CouchDoc>(`kagami-it-local-${label}-${dbCounter}-${crypto.randomUUID()}`, {
    adapter: "memory",
  });
  return new LocalDB(pouch);
}

function uniqueRemoteDbName(label: string): string {
  return `kagami_it_${label}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

async function createRemoteDb(settings: KagamiSettings): Promise<void> {
  const result = await testCouchConnection(settings, true);
  if (!result.ok) throw new Error(`Failed to create remote test DB: ${result.message}`);
}

async function deleteRemoteDb(settings: KagamiSettings): Promise<void> {
  const fetcher = createRemoteFetch(settings);
  const base = stripTrailingSlashes(settings.couchDB_URI);
  await fetcher(`${base}/${encodeURIComponent(settings.couchDB_DBNAME)}`, { method: "DELETE" });
}

interface SyncRecorder {
  readonly callbacks: ReplicatorCallbacks;
  readonly pulled: NoteDoc[];
  readonly errors: SyncError[];
}

function makeSyncRecorder(): SyncRecorder {
  const pulled: NoteDoc[] = [];
  const errors: SyncError[] = [];
  let totalTransferred = 0;
  return {
    pulled,
    errors,
    callbacks: {
      onPulledDocs: (docs) => {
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
  replicator: CouchReplicator,
  db: LocalDB,
  settings: KagamiSettings,
  deviceId: string,
): Promise<NoteDoc[]> {
  const recorder = makeSyncRecorder();
  const outcome = await replicator.syncOnce(db.pouch, settings, deviceId, recorder.callbacks);
  expect(outcome.status).toBe("completed");
  expect(recorder.errors).toEqual([]);
  return recorder.pulled;
}

describe("CouchDB connectivity, configuration, and lock enforcement", () => {
  it("tests connectivity, auto-creates a missing database, and validates server configuration", async () => {
    const env = readCouchEnv();
    const settings = makeSettings(env, uniqueRemoteDbName("conn"));
    try {
      const missing = await testCouchConnection(settings, false);
      expect(missing.ok).toBe(false);

      const created = await testCouchConnection(settings, true);
      expect(created).toEqual({ ok: true, docCount: 0 });

      const initialChecks = await checkCouchServerConfig(settings);
      expect(initialChecks.length).toBeGreaterThan(0);
      if (initialChecks.some((item) => !item.ok)) {
        const fixed = await fixCouchServerConfig(settings, initialChecks);
        expect(fixed).toBeGreaterThan(0);
      }
      const afterChecks = await checkCouchServerConfig(settings);
      expect(afterChecks.every((item) => item.ok)).toBe(true);
    } finally {
      await deleteRemoteDb(settings);
    }
  });

  it("enforces remote lock milestones for unaccepted devices while allowing the locking device", async () => {
    const env = readCouchEnv();
    const settings = makeSettings(env, uniqueRemoteDbName("lock"), { encrypt: false });
    const dbOwner = openLocalMemoryDb("owner");
    const dbOther = openLocalMemoryDb("other");
    const repOwner = new CouchReplicator();
    const repOther = new CouchReplicator();

    try {
      await createRemoteDb(settings);
      const opened = await openConfiguredRemotePouch(settings);
      try {
        await writeRemoteLockState(opened.remote, true, "device-owner");
      } finally {
        await opened.close();
      }

      const otherOutcome = await repOther.syncOnce(
        dbOther.pouch,
        settings,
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
    const cfg = makeLocalDbConfig(settings);
    const dbA = openLocalMemoryDb("a");
    const dbB = openLocalMemoryDb("b");
    const repA = new CouchReplicator();
    const repB = new CouchReplicator();

    try {
      await createRemoteDb(settings);
      const secretText = "Confidential note paragraph 1\n\nConfidential note paragraph 2\n";
      const binaryBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 255, 42]);

      await dbA.putFile(
        {
          path: "Secret/Plan.md",
          ctime: 1000,
          mtime: 2000,
          size: secretText.length,
          content: { kind: "text", text: secretText },
        },
        cfg,
      );
      await dbA.putFile(
        {
          path: "Secret/badge.png",
          ctime: 1000,
          mtime: 2100,
          size: binaryBytes.byteLength,
          content: { kind: "binary", bytes: binaryBytes },
        },
        cfg,
      );

      await assertSyncCompleted(repA, dbA, settings, "device-a");

      const fetcher = createRemoteFetch(settings);
      const allDocsRes = await fetcher(`${env.uri}/${settings.couchDB_DBNAME}/_all_docs?include_docs=true`, {
        method: "GET",
      });
      expect(allDocsRes.ok).toBe(true);
      const rawServerBody = await allDocsRes.text();
      expect(rawServerBody).not.toContain("Confidential note");
      expect(rawServerBody).not.toContain("Secret/Plan.md");
      expect(rawServerBody).toContain("%=");

      const pulledNotes = await assertSyncCompleted(repB, dbB, settings, "device-b");
      expect(pulledNotes.length).toBeGreaterThanOrEqual(2);

      const noteB = await dbB.getNoteByPath("Secret/Plan.md", cfg);
      expect(noteB).toBeDefined();
      if (noteB === undefined) return;
      expect(await dbB.readNoteContent(noteB)).toEqual({ kind: "text", text: secretText });

      const binB = await dbB.getNoteByPath("Secret/badge.png", cfg);
      expect(binB).toBeDefined();
      if (binB === undefined) return;
      const binContent = await dbB.readNoteContent(binB);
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
    const db = openLocalMemoryDb("e2ee-guard");
    const rep = new CouchReplicator();

    try {
      await createRemoteDb(settings);
      const fetcher = createRemoteFetch(settings);
      const putRes = await fetcher(`${env.uri}/${settings.couchDB_DBNAME}/h%3Acleartext_attack`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ _id: "h:cleartext_attack", type: "leaf", data: "unencrypted-body" }),
      });
      expect(putRes.ok).toBe(true);

      const outcome = await rep.syncOnce(db.pouch, settings, "device-guard", makeSyncRecorder().callbacks);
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
    const cfg = makeLocalDbConfig(settings);
    const dbA = openLocalMemoryDb("merge-a");
    const dbB = openLocalMemoryDb("merge-b");
    const repA = new CouchReplicator();
    const repB = new CouchReplicator();

    try {
      await createRemoteDb(settings);
      const seed = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\n";
      const seeded = await dbA.putFile(
        { path: "Shared.md", ctime: 1000, mtime: 1000, size: seed.length, content: { kind: "text", text: seed } },
        cfg,
      );
      await assertSyncCompleted(repA, dbA, settings, "dev-a");
      await assertSyncCompleted(repB, dbB, settings, "dev-b");

      const editA = "Line 1 from A\nLine 2\nLine 3\nLine 4\nLine 5\n";
      const editB = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5 from B\n";
      await dbA.putFile(
        { path: "Shared.md", ctime: 1000, mtime: 2000, size: editA.length, content: { kind: "text", text: editA } },
        cfg,
      );
      await dbB.putFile(
        { path: "Shared.md", ctime: 1000, mtime: 2500, size: editB.length, content: { kind: "text", text: editB } },
        cfg,
      );

      await assertSyncCompleted(repA, dbA, settings, "dev-a");
      await assertSyncCompleted(repB, dbB, settings, "dev-b");
      await assertSyncCompleted(repA, dbA, settings, "dev-a");

      const resolver = new ConflictResolver(dbA, async () => await Promise.resolve({ kind: "cancel" }));
      const resolved = await resolver.resolveIfConflicted(seeded.id, "auto-merge", cfg);
      expect(resolved.status).toBe("resolved");
      if (resolved.status !== "resolved") return;
      expect(resolved.winningText).toBe("Line 1 from A\nLine 2\nLine 3\nLine 4\nLine 5 from B\n");

      await assertSyncCompleted(repA, dbA, settings, "dev-a");

      const opened = await openConfiguredRemotePouch(settings);
      try {
        const gc = await reclaimUnreachableChunks(opened.remote);
        expect(gc.deletedChunks).toBeGreaterThanOrEqual(1);
      } finally {
        await opened.close();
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
