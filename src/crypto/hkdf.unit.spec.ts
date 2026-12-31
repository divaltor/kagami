import { describe, expect, it } from "bun:test";
import { parseSettings } from "@/domain/settings";
import { EDEN_HKDF_KEY, KAGAMI_SETUP_URI_BASE, LEGACY_SETUP_URI_BASE } from "@/domain/types";
import type { ChunkDoc, NoteDoc } from "@/domain/types";
import {
  UnencryptedContentError,
  UnsupportedCipherFormatError,
  decryptDocFromRemote,
  encryptDocForRemote,
} from "./hkdf";
import type { HkdfCodecOptions } from "./hkdf";
import { computeKeyedDocumentId, deriveOrImportIdKey, formatIdRecoveryCode } from "./id-derivation";
import { decodeSetupUri, encodeSetupUri, renderSetupQrSvg } from "./setup-uri";

function makeCodecOptions(acceptUnencryptedContent = false): HkdfCodecOptions {
  const salt = new Uint8Array(new ArrayBuffer(32));
  salt.fill(7);
  return {
    passphrase: "correct-horse-battery-staple",
    getSalt: async () => await Promise.resolve(salt),
    acceptUnencryptedContent,
  };
}

describe("HKDF/v3 CouchDB wire codec", () => {
  it("encrypts and decrypts chunk documents with the %= HKDF header", async () => {
    const codec = makeCodecOptions();
    const chunk: ChunkDoc = { _id: "h:+abcdef0123", type: "leaf", data: "secret note chunk" };

    const remote = await encryptDocForRemote(chunk, codec);
    expect(remote.type).toBe("leaf");
    if (remote.type !== "leaf") return;
    expect(remote.e_).toBe(true);
    expect(remote.data.startsWith("%=")).toBe(true);
    expect(remote.data).not.toContain("secret note chunk");

    const local = await decryptDocFromRemote(remote, codec);
    expect(local).toEqual(chunk);
  });

  it("encrypts obfuscated note metadata and eden payloads and restores them on pull", async () => {
    const codec = makeCodecOptions();
    const note: NoteDoc = {
      _id: "f:0123456789abcdef",
      path: "Journal/2026-12-31.md",
      children: ["h:+chunk1"],
      ctime: 1_700_000_000_000,
      mtime: 1_700_000_100_000,
      size: 42,
      type: "plain",
      eden: { "h:+chunk1": { data: "inline body", epoch: 1 } },
    };

    const remote = await encryptDocForRemote(note, codec);
    expect(remote.type).toBe("plain");
    if (remote.type !== "plain") return;
    expect(remote.path.startsWith("/\\:")).toBe(true);
    expect(remote.mtime).toBe(0);
    expect(remote.children).toEqual([]);
    expect(remote.eden?.[EDEN_HKDF_KEY]).toBeDefined();
    expect(remote.eden?.["h:+chunk1"]).toBeUndefined();

    const restored = await decryptDocFromRemote(remote, codec);
    expect(restored).toEqual(note);
  });

  it("refuses unencrypted chunks and plaintext eden when E2EE is enabled", async () => {
    const codec = makeCodecOptions(false);
    const plaintextChunk: ChunkDoc = { _id: "h:plainchunk", type: "leaf", data: "cleartext" };
    await expect(decryptDocFromRemote(plaintextChunk, codec)).rejects.toThrow(UnencryptedContentError);

    const plaintextEdenNote: NoteDoc = {
      _id: "notes/a.md",
      path: "notes/a.md",
      children: [],
      ctime: 1,
      mtime: 2,
      size: 3,
      type: "plain",
      eden: { "h:+c1": { data: "leaked", epoch: 1 } },
    };
    await expect(decryptDocFromRemote(plaintextEdenNote, codec)).rejects.toThrow(UnencryptedContentError);
  });

  it("rejects legacy non-HKDF cipher prefixes with UnsupportedCipherFormatError", async () => {
    const codec = makeCodecOptions(false);
    const legacyChunk: ChunkDoc = { _id: "h:+legacy", type: "leaf", data: "%~v1payload", e_: true };
    await expect(decryptDocFromRemote(legacyChunk, codec)).rejects.toThrow(UnsupportedCipherFormatError);
  });
});

describe("ID derivation v1 and Setup URI codec", () => {
  it("round-trips a recovery code and produces deterministic keyed document IDs", async () => {
    const hexKey = "0123456789abcdef".repeat(4);
    const code = formatIdRecoveryCode(hexKey);
    expect(code).toBe(`sls-id-v1:${hexKey}`);
    expect(await deriveOrImportIdKey(code)).toBe(hexKey);

    const docIdA = await computeKeyedDocumentId(hexKey, "notes/test.md");
    const docIdB = await computeKeyedDocumentId(hexKey, "notes/test.md");
    const docIdOther = await computeKeyedDocumentId(hexKey, "notes/other.md");
    expect(docIdA).toBe(docIdB);
    expect(docIdA).not.toBe(docIdOther);
    expect(docIdA).toHaveLength(64);
  });

  it("encodes and decodes time-bound Setup URIs within their 7-day window and rejects expired ones", async () => {
    const nowMs = Date.UTC(2026, 6, 10, 12, 0, 0);
    const nextWindowMs = nowMs + 7 * 24 * 60 * 60 * 1000;
    const original = parseSettings({
      isConfigured: true,
      couchDB_URI: "https://couch.example.test",
      couchDB_USER: "bob",
      couchDB_PASSWORD: "pw",
      couchDB_DBNAME: "vault",
      passphrase: "e2ee-password",
      syncMode: "periodic",
      periodicReplicationInterval: 120,
      conflictPolicy: "ask",
    });

    const encoded = await encodeSetupUri(original, "transfer-pass", "ephemeral", nowMs);
    expect(encoded.uri.startsWith(KAGAMI_SETUP_URI_BASE)).toBe(true);
    expect(encoded.usableUntil).not.toBeNull();
    expect(renderSetupQrSvg(encoded.uri)).toContain("<svg");

    const decoded = await decodeSetupUri(encoded.uri, "transfer-pass", nowMs + 60_000);
    expect(decoded.couchDB_URI).toBe("https://couch.example.test");
    expect(decoded.couchDB_DBNAME).toBe("vault");
    expect(decoded.syncMode).toBe("periodic");
    expect(decoded.periodicReplicationInterval).toBe(120);
    expect(decoded.conflictPolicy).toBe("ask");

    const legacyPrefixUri = encoded.uri.replace(KAGAMI_SETUP_URI_BASE, LEGACY_SETUP_URI_BASE);
    const decodedLegacy = await decodeSetupUri(legacyPrefixUri, "transfer-pass", nowMs + 60_000);
    expect(decodedLegacy.couchDB_DBNAME).toBe("vault");

    await expect(decodeSetupUri(encoded.uri, "transfer-pass", nextWindowMs)).rejects.toThrow("Failed to decrypt");
  });
});
