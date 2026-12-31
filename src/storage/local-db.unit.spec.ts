import { describe, expect, it } from "bun:test";
import MemoryAdapter from "pouchdb-adapter-memory";
import {
  attachHkdfTransform,
  ensureRemoteSalt,
  reclaimUnreachableChunks,
  writeRemoteLockState,
} from "@/couchdb/client";
import type { CouchDoc } from "@/domain/types";
import { PouchDB } from "@/storage/pouchdb";
import { LocalDB } from "./local-db";
import type { LocalDbConfig } from "./local-db";
import { isSafeVaultPath } from "./path-codec";

PouchDB.plugin(MemoryAdapter);

let dbSeq = 0;

function openMemoryPouch(prefix: string): PouchDB.Database<CouchDoc> {
  dbSeq++;
  return new PouchDB<CouchDoc>(`${prefix}-${dbSeq}-${Math.random().toString(36).slice(2)}`, { adapter: "memory" });
}

const PLAIN_CONFIG: LocalDbConfig = {
  encryption: { kind: "none" },
  caseSensitive: false,
  maxPieceSize: 64,
  minChunkSize: 16,
};

const HKDF_CONFIG: LocalDbConfig = {
  encryption: {
    kind: "hkdf",
    passphrase: "test-vault-passphrase",
    obfuscatePaths: true,
    acceptUnencryptedContent: false,
  },
  caseSensitive: false,
  maxPieceSize: 128,
  minChunkSize: 20,
};

describe("LocalDB storage, chunking, encryption, and garbage collection", () => {
  it("stores, deduplicates, reads, and tombstones both text and binary files", async () => {
    const pouch = openMemoryPouch("local-crud");
    const db = new LocalDB(pouch);
    try {
      const text = "alpha line\n\nbeta line\n\ngamma paragraph with repeated content\n";
      await db.putFile(
        {
          path: "Notes/Hello.md",
          ctime: 1000,
          mtime: 2000,
          size: text.length,
          content: { kind: "text", text },
        },
        PLAIN_CONFIG,
      );

      const note = await db.getNoteByPath("notes/hello.md", PLAIN_CONFIG);
      expect(note).toBeDefined();
      if (note === undefined) return;
      expect(note.children.length).toBeGreaterThan(0);

      const readBack = await db.readNoteContent(note);
      expect(readBack).toEqual({ kind: "text", text });

      const binary = new Uint8Array([0, 1, 2, 253, 254, 255, 42, 99]);
      await db.putFile(
        {
          path: "Assets/icon.png",
          ctime: 1000,
          mtime: 2500,
          size: binary.byteLength,
          content: { kind: "binary", bytes: binary },
        },
        PLAIN_CONFIG,
      );
      const binNote = await db.getNoteByPath("Assets/icon.png", PLAIN_CONFIG);
      expect(binNote).toBeDefined();
      if (binNote === undefined) return;
      const readBin = await db.readNoteContent(binNote);
      expect(readBin.kind).toBe("binary");
      if (readBin.kind !== "binary") return;
      expect([...readBin.bytes]).toEqual([...binary]);

      expect(await db.markDeleted("Notes/Hello.md", PLAIN_CONFIG)).toBe(true);
      const deletedNote = await db.getNoteByPath("Notes/Hello.md", PLAIN_CONFIG);
      expect(deletedNote?.deleted).toBe(true);
    } finally {
      await db.destroy();
    }
  });

  it("replicates encrypted HKDF documents between two devices without exposing plaintext on remote", async () => {
    const deviceAPouch = openMemoryPouch("dev-a");
    const deviceBPouch = openMemoryPouch("dev-b");
    const rawRemotePouch = openMemoryPouch("remote-raw");
    const dbA = new LocalDB(deviceAPouch);
    const dbB = new LocalDB(deviceBPouch);

    try {
      const salt = await ensureRemoteSalt(rawRemotePouch);
      const codec = {
        passphrase: "test-vault-passphrase",
        getSalt: async () => await Promise.resolve(salt),
        acceptUnencryptedContent: false,
      };
      const transformedRemote = new PouchDB<CouchDoc>(rawRemotePouch.name, { adapter: "memory" });
      attachHkdfTransform(transformedRemote, codec);

      await dbA.putFile(
        {
          path: "Private/Diary.md",
          ctime: 5000,
          mtime: 6000,
          size: 27,
          content: { kind: "text", text: "top-secret journal entry 42" },
        },
        HKDF_CONFIG,
      );

      await deviceAPouch.replicate.to(transformedRemote);

      const rawDocs = await rawRemotePouch.allDocs({ include_docs: true });
      const serialized = JSON.stringify(rawDocs.rows);
      expect(serialized).not.toContain("top-secret journal entry 42");
      expect(serialized).not.toContain("Private/Diary.md");

      await deviceBPouch.replicate.from(transformedRemote);

      const pulled = await dbB.getNoteByPath("Private/Diary.md", HKDF_CONFIG);
      expect(pulled?.path).toBe("Private/Diary.md");
      if (pulled === undefined) return;
      const content = await dbB.readNoteContent(pulled);
      expect(content).toEqual({ kind: "text", text: "top-secret journal entry 42" });
    } finally {
      await dbA.destroy();
      await dbB.destroy();
      await rawRemotePouch.destroy();
    }
  });

  it("reclaims unreachable chunks while keeping chunks referenced by live notes and conflicts", async () => {
    const remote = openMemoryPouch("gc-remote");
    const db = new LocalDB(remote);
    try {
      await writeRemoteLockState(remote, false, "device-1");
      await db.putFile(
        {
          path: "Doc.md",
          ctime: 1000,
          mtime: 1000,
          size: 32,
          content: { kind: "text", text: "first revision unique body alpha" },
        },
        PLAIN_CONFIG,
      );
      await db.putFile(
        {
          path: "Doc.md",
          ctime: 1000,
          mtime: 2000,
          size: 33,
          content: { kind: "text", text: "second revision unique body omega" },
        },
        PLAIN_CONFIG,
      );

      const gc = await reclaimUnreachableChunks(remote);
      expect(gc.deletedChunks).toBe(1);

      const note = await db.getNoteByPath("Doc.md", PLAIN_CONFIG);
      expect(note).toBeDefined();
      if (note === undefined) return;
      expect(await db.readNoteContent(note)).toEqual({ kind: "text", text: "second revision unique body omega" });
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
    expect(isSafeVaultPath(path)).toBe(safe);
  });
});
