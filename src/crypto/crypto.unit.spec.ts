import { describe, expect, it } from "bun:test";
import { CouchDoc } from "@/domain/couch-doc";
import { Settings } from "@/domain/settings";
import { DocCodec } from "@/crypto/doc-codec";
import { IdDerivation } from "@/crypto/id-derivation";
import { SetupUri } from "@/crypto/setup-uri";

function makeCodecOptions(acceptUnencryptedContent = false): DocCodec.Options {
  const salt = new Uint8Array(new ArrayBuffer(32));
  salt.fill(7);
  return { passphrase: "correct-horse-battery-staple", salt, acceptUnencryptedContent };
}

describe("HKDF/v3 CouchDB wire codec", () => {
  it("encrypts and decrypts chunk documents with the %= HKDF header", async () => {
    const codec = makeCodecOptions();
    const chunk: CouchDoc.Chunk = { _id: "h:+abcdef0123", type: "leaf", data: "secret note chunk" };

    const remote = await DocCodec.encode(chunk, codec);
    expect(remote.type).toBe("leaf");
    if (remote.type !== "leaf") return;
    expect(remote.e_).toBe(true);
    expect(remote.data.startsWith("%=")).toBe(true);
    expect(remote.data).not.toContain("secret note chunk");

    const local = await DocCodec.decode(remote, codec);
    expect(local).toEqual(chunk);
  });

  it("encrypts obfuscated note metadata and eden payloads and restores them on pull", async () => {
    const codec = makeCodecOptions();
    const note: CouchDoc.Note = {
      _id: "f:0123456789abcdef",
      path: "Journal/2026-12-31.md",
      children: ["h:+chunk1"],
      ctime: 1_700_000_000_000,
      mtime: 1_700_000_100_000,
      size: 42,
      type: "plain",
      eden: { "h:+chunk1": { data: "inline body", epoch: 1 } },
    };

    const remote = await DocCodec.encode(note, codec);
    expect(remote.type).toBe("plain");
    if (remote.type !== "plain") return;
    expect(remote.path.startsWith("/\\:")).toBe(true);
    expect(remote.mtime).toBe(0);
    expect(remote.children).toEqual([]);
    expect(remote.eden?.[CouchDoc.EDEN_HKDF_KEY]).toBeDefined();
    expect(remote.eden?.["h:+chunk1"]).toBeUndefined();

    const restored = await DocCodec.decode(remote, codec);
    expect(restored).toEqual(note);
  });

  it("refuses unencrypted chunks and plaintext eden when E2EE is enabled", async () => {
    const codec = makeCodecOptions(false);
    const plaintextChunk: CouchDoc.Chunk = { _id: "h:plainchunk", type: "leaf", data: "cleartext" };
    await expect(DocCodec.decode(plaintextChunk, codec)).rejects.toThrow(DocCodec.UnencryptedContentError);

    const plaintextEdenNote: CouchDoc.Note = {
      _id: "notes/a.md",
      path: "notes/a.md",
      children: [],
      ctime: 1,
      mtime: 2,
      size: 3,
      type: "plain",
      eden: { "h:+c1": { data: "leaked", epoch: 1 } },
    };
    await expect(DocCodec.decode(plaintextEdenNote, codec)).rejects.toThrow(DocCodec.UnencryptedContentError);
  });

  it("rejects legacy non-HKDF cipher prefixes with UnsupportedCipherFormatError", async () => {
    const codec = makeCodecOptions(false);
    const legacyChunk: CouchDoc.Chunk = { _id: "h:+legacy", type: "leaf", data: "%~v1payload", e_: true };
    await expect(DocCodec.decode(legacyChunk, codec)).rejects.toThrow(DocCodec.UnsupportedCipherFormatError);
  });
});

describe("ID derivation v1 and Setup URI codec", () => {
  it("round-trips a recovery code and produces deterministic keyed document IDs", async () => {
    const hexKey = "0123456789abcdef".repeat(4);
    const code = IdDerivation.recoveryCode(hexKey);
    expect(code).toBe(`sls-id-v1:${hexKey}`);
    expect(await IdDerivation.importKey(code)).toBe(hexKey);

    const docIdA = await IdDerivation.documentId(hexKey, "notes/test.md");
    const docIdB = await IdDerivation.documentId(hexKey, "notes/test.md");
    const docIdOther = await IdDerivation.documentId(hexKey, "notes/other.md");
    expect(docIdA).toBe(docIdB);
    expect(docIdA).not.toBe(docIdOther);
    expect(docIdA).toHaveLength(64);
  });

  it("encodes and decodes time-bound Setup URIs within their 7-day window and rejects expired ones", async () => {
    const nowMs = Date.UTC(2026, 6, 10, 12, 0, 0);
    const nextWindowMs = nowMs + 7 * 24 * 60 * 60 * 1000;
    const original = Settings.Stored.parse({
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

    const encoded = await SetupUri.encode(original, "transfer-pass", nowMs);
    expect(encoded.uri.startsWith(SetupUri.BASE)).toBe(true);
    expect(encoded.usableUntil).toBe(Date.UTC(2026, 6, 16));

    const svg = SetupUri.qrSvg(encoded.uri);
    expect(svg).toContain("<svg");
    expect(svg).toContain("viewBox=");
    expect(svg).not.toMatch(/<svg[^>]*\b(?:width|height)=/u);

    const decoded = await SetupUri.decode(encoded.uri, "transfer-pass", nowMs + 60_000);
    expect(decoded.couchDB_URI).toBe("https://couch.example.test");
    expect(decoded.couchDB_DBNAME).toBe("vault");
    expect(decoded.syncMode).toBe("periodic");
    expect(decoded.periodicReplicationInterval).toBe(120);
    expect(decoded.conflictPolicy).toBe("ask");

    const legacyPrefixUri = encoded.uri.replace(SetupUri.BASE, SetupUri.LEGACY_BASE);
    const decodedLegacy = await SetupUri.decode(legacyPrefixUri, "transfer-pass", nowMs + 60_000);
    expect(decodedLegacy.couchDB_DBNAME).toBe("vault");

    const withVaultParam = encoded.uri.replace("?settings=", "?vault=Mobile&settings=");
    const decodedWithVault = await SetupUri.decode(withVaultParam, "transfer-pass", nowMs + 60_000);
    expect(decodedWithVault.couchDB_DBNAME).toBe("vault");

    const protocolSettingsParam = new URL(encoded.uri).searchParams.get("settings");
    expect(protocolSettingsParam?.startsWith("%$")).toBe(true);
    const decodedFromProtocol = await SetupUri.decodePayload(
      protocolSettingsParam ?? "",
      "transfer-pass",
      nowMs + 60_000,
    );
    expect(decodedFromProtocol.couchDB_URI).toBe("https://couch.example.test");
    expect(decodedFromProtocol.couchDB_DBNAME).toBe("vault");

    const spaceMangledParam = (protocolSettingsParam ?? "").replaceAll("+", " ");
    const decodedFromSpaceMangled = await SetupUri.decodePayload(spaceMangledParam, "transfer-pass", nowMs + 60_000);
    expect(decodedFromSpaceMangled.couchDB_DBNAME).toBe("vault");

    const rawEncodedParam = encoded.uri.slice(SetupUri.BASE.length);
    const decodedFromPercentEncoded = await SetupUri.decodePayload(rawEncodedParam, "transfer-pass", nowMs + 60_000);
    expect(decodedFromPercentEncoded.couchDB_DBNAME).toBe("vault");

    await expect(SetupUri.decode(encoded.uri, "transfer-pass", nextWindowMs)).rejects.toThrow("Failed to decrypt");
  });
});
