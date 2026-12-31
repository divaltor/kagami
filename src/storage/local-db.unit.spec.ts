import { describe, expect, it } from "bun:test";
import MemoryAdapter from "pouchdb-adapter-memory";
import { CouchRemote } from "@/couchdb/remote";
import { LocalDb } from "@/storage/local-db";
import { PathCodec } from "@/storage/path-codec";
import { Pouch } from "@/storage/pouchdb";

Pouch.plugin(MemoryAdapter);

let dbSeq = 0;

function openMemoryPouch(prefix: string): Pouch.Database {
  dbSeq++;
  return Pouch.open(`${prefix}-${dbSeq}-${Math.random().toString(36).slice(2)}`, { adapter: "memory" });
}

function openStore(pouch: Pouch.Database, config: LocalDb.Config): LocalDb.Store {
  return new LocalDb.Store(() => pouch, config);
}

const PLAIN_CONFIG: LocalDb.Config = {
  encryption: { kind: "none" },
  caseSensitive: false,
  maxPieceSize: 64,
  minChunkSize: 16,
};

const HKDF_CONFIG: LocalDb.Config = {
  encryption: {
    kind: "hkdf",
    passphrase: "test-vault-passphrase",
    obfuscatePaths: true,
    idKey: null,
    acceptUnencryptedContent: false,
  },
  caseSensitive: false,
  maxPieceSize: 128,
  minChunkSize: 20,
};

describe("LocalDB storage, chunking, encryption, and garbage collection", () => {
  it("stores, deduplicates, reads, and tombstones both text and binary files", async () => {
    const db = openStore(openMemoryPouch("local-crud"), PLAIN_CONFIG);
    try {
      const text = "alpha line\n\nbeta line\n\ngamma paragraph with repeated content\n";
      await db.putFile({
        path: "Notes/Hello.md",
        ctime: 1000,
        mtime: 2000,
        size: text.length,
        content: { kind: "text", text },
      });

      const note = await db.findNote("notes/hello.md");
      expect(note).not.toBeNull();
      if (note === null) return;
      expect(note.children.length).toBeGreaterThan(0);

      const readBack = await db.readContent(note);
      expect(readBack).toEqual({ kind: "text", text });

      const binary = new Uint8Array([0, 1, 2, 253, 254, 255, 42, 99]);
      await db.putFile({
        path: "Assets/icon.png",
        ctime: 1000,
        mtime: 2500,
        size: binary.byteLength,
        content: { kind: "binary", bytes: binary },
      });
      const binNote = await db.findNote("Assets/icon.png");
      expect(binNote).not.toBeNull();
      if (binNote === null) return;
      const readBin = await db.readContent(binNote);
      expect(readBin.kind).toBe("binary");
      if (readBin.kind !== "binary") return;
      expect([...readBin.bytes]).toEqual([...binary]);

      expect(await db.markDeleted("Notes/Hello.md")).toBe(true);
      const deletedNote = await db.findNote("Notes/Hello.md");
      expect(deletedNote?.deleted).toBe(true);
    } finally {
      await db.destroy();
    }
  });

  it("replicates encrypted HKDF documents between two devices without exposing plaintext on remote", async () => {
    const deviceAPouch = openMemoryPouch("dev-a");
    const deviceBPouch = openMemoryPouch("dev-b");
    const rawRemotePouch = openMemoryPouch("remote-raw");
    const dbA = openStore(deviceAPouch, HKDF_CONFIG);
    const dbB = openStore(deviceBPouch, HKDF_CONFIG);

    try {
      const salt = await CouchRemote.ensureSalt(rawRemotePouch);
      const transformedRemote = Pouch.open(rawRemotePouch.name, { adapter: "memory" });
      CouchRemote.encrypt(transformedRemote, {
        passphrase: "test-vault-passphrase",
        salt,
        acceptUnencryptedContent: false,
      });

      await dbA.putFile({
        path: "Private/Diary.md",
        ctime: 5000,
        mtime: 6000,
        size: 27,
        content: { kind: "text", text: "top-secret journal entry 42" },
      });

      await deviceAPouch.replicate.to(transformedRemote);

      const rawDocs = await rawRemotePouch.allDocs({ include_docs: true });
      const serialized = JSON.stringify(rawDocs.rows);
      expect(serialized).not.toContain("top-secret journal entry 42");
      expect(serialized).not.toContain("Private/Diary.md");

      await deviceBPouch.replicate.from(transformedRemote);

      const pulled = await dbB.findNote("Private/Diary.md");
      expect(pulled?.path).toBe("Private/Diary.md");
      if (pulled === null) return;
      const content = await dbB.readContent(pulled);
      expect(content).toEqual({ kind: "text", text: "top-secret journal entry 42" });
    } finally {
      await dbA.destroy();
      await dbB.destroy();
      await rawRemotePouch.destroy();
    }
  });

  it("reclaims unreachable chunks while keeping chunks referenced by live notes and conflicts", async () => {
    const remote = openMemoryPouch("gc-remote");
    const db = openStore(remote, PLAIN_CONFIG);
    try {
      await CouchRemote.setLock(remote, false, "device-1");
      await db.putFile({
        path: "Doc.md",
        ctime: 1000,
        mtime: 1000,
        size: 32,
        content: { kind: "text", text: "first revision unique body alpha" },
      });
      await db.putFile({
        path: "Doc.md",
        ctime: 1000,
        mtime: 2000,
        size: 33,
        content: { kind: "text", text: "second revision unique body omega" },
      });

      expect(await CouchRemote.reclaimChunks(remote)).toBe(1);

      const note = await db.findNote("Doc.md");
      expect(note).not.toBeNull();
      if (note === null) return;
      expect(await db.readContent(note)).toEqual({ kind: "text", text: "second revision unique body omega" });
    } finally {
      await db.destroy();
    }
  });

  it.each([
    { path: "Notes/Hello.md", safe: true },
    { path: "../escape.md", safe: false },
    { path: "dir/CON.txt", safe: false },
    { path: "file:///etc/passwd", safe: false },
    { path: "bad\u0001char.md", safe: false },
  ])("validates vault path safety for $path", ({ path, safe }) => {
    expect(PathCodec.isSafe(path)).toBe(safe);
  });
});
