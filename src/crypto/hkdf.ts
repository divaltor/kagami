import { decrypt as decryptHkdfRaw, encrypt as encryptHkdfRaw } from "octagonal-wheels/encryption/hkdf";
import { z } from "zod";
import {
  CHUNK_PREFIX,
  EDEN_HKDF_KEY,
  ENCRYPTED_CHUNK_PREFIX,
  OBFUSCATED_ID_PREFIX,
  edenEntrySchema,
} from "@/domain/types";
import type { CouchDoc, EdenMap, NoteDoc } from "@/domain/types";

const HKDF_CIPHER_HEADER = "%=";
const ENCRYPTED_META_PREFIX = "/\\:";

const encryptedMetadataSchema = z.object({
  path: z.string(),
  mtime: z.number(),
  ctime: z.number(),
  size: z.number(),
  children: z.array(z.string()).optional(),
});

const edenMapSchema = z.record(z.string(), edenEntrySchema);

export class UnencryptedContentError extends Error {
  override readonly name = "UnencryptedContentError";
  constructor(
    readonly documentId: string,
    readonly kind: "chunk" | "eden",
  ) {
    super(`Refused unencrypted ${kind} in document ${documentId} while E2EE is enabled.`);
  }
}

export class UnsupportedCipherFormatError extends Error {
  override readonly name = "UnsupportedCipherFormatError";
  constructor(readonly documentId: string) {
    super(`Document ${documentId} uses a legacy or unsupported encryption format. Only HKDF/v3 is supported.`);
  }
}

export interface HkdfCodecOptions {
  readonly passphrase: string;
  readonly getSalt: () => Promise<Uint8Array<ArrayBuffer>>;
  readonly acceptUnencryptedContent: boolean;
}

function isEncryptedChunkOrSyncInfo(doc: CouchDoc): doc is Extract<CouchDoc, { type: "leaf" | "syncinfo" }> {
  if (doc.type === "syncinfo") return true;
  return doc.type === "leaf" && doc._id.startsWith(ENCRYPTED_CHUNK_PREFIX);
}

function isEncryptedMetadataPath(path: string): boolean {
  return path.startsWith(ENCRYPTED_META_PREFIX);
}

function isObfuscatedNote(doc: CouchDoc): doc is NoteDoc {
  return (doc.type === "plain" || doc.type === "newnote") && doc._id.startsWith(OBFUSCATED_ID_PREFIX);
}

function hasPlaintextEden(eden: EdenMap | undefined): boolean {
  if (eden === undefined) return false;
  for (const key of Object.keys(eden)) {
    if (key !== EDEN_HKDF_KEY) return true;
  }
  return false;
}

function isSkippedByPolicy(doc: CouchDoc, acceptUnencrypted: boolean): boolean {
  return acceptUnencrypted || doc._id.startsWith("_local/") || ("_deleted" in doc && doc._deleted === true);
}

function assertEncryptedPolicy(doc: CouchDoc, acceptUnencrypted: boolean): void {
  if (isSkippedByPolicy(doc, acceptUnencrypted)) return;
  if (doc.type === "leaf" && doc._id.startsWith(CHUNK_PREFIX) && doc.e_ !== true) {
    throw new UnencryptedContentError(doc._id, "chunk");
  }
  if ((doc.type === "plain" || doc.type === "newnote") && hasPlaintextEden(doc.eden)) {
    throw new UnencryptedContentError(doc._id, "eden");
  }
}

async function encryptNoteFields(doc: NoteDoc, options: HkdfCodecOptions): Promise<NoteDoc> {
  let next: NoteDoc = { ...doc };
  if (next.eden !== undefined && Object.keys(next.eden).length > 0 && next.eden[EDEN_HKDF_KEY] === undefined) {
    const salt = await options.getSalt();
    const cipher = await encryptHkdfRaw(JSON.stringify(next.eden), options.passphrase, salt);
    next = { ...next, eden: { [EDEN_HKDF_KEY]: { data: cipher, epoch: 999_999 } } };
  }
  if (isObfuscatedNote(next) && !isEncryptedMetadataPath(next.path)) {
    const salt = await options.getSalt();
    const metaJson = JSON.stringify({
      path: next.path,
      mtime: next.mtime,
      ctime: next.ctime,
      size: next.size,
      children: next.children,
    });
    const cipher = await encryptHkdfRaw(metaJson, options.passphrase, salt);
    next = { ...next, path: `${ENCRYPTED_META_PREFIX}${cipher}`, mtime: 0, ctime: 0, size: 0, children: [] };
  }
  return next;
}

async function decryptNoteFields(doc: NoteDoc, options: HkdfCodecOptions): Promise<NoteDoc> {
  let next: NoteDoc = { ...doc };
  if (isObfuscatedNote(next) && isEncryptedMetadataPath(next.path)) {
    const salt = await options.getSalt();
    const plain = await decryptHkdfRaw(next.path.slice(ENCRYPTED_META_PREFIX.length), options.passphrase, salt);
    const meta = encryptedMetadataSchema.parse(JSON.parse(plain));
    next = {
      ...next,
      path: meta.path,
      mtime: meta.mtime,
      ctime: meta.ctime,
      size: meta.size,
      children: meta.children ?? next.children,
    };
  }
  const hkdfEden = next.eden?.[EDEN_HKDF_KEY];
  if (hkdfEden !== undefined) {
    const salt = await options.getSalt();
    const plain = await decryptHkdfRaw(hkdfEden.data, options.passphrase, salt);
    next = { ...next, eden: edenMapSchema.parse(JSON.parse(plain)) };
  }
  return next;
}

export async function encryptDocForRemote(doc: CouchDoc, options: HkdfCodecOptions): Promise<CouchDoc> {
  if (isEncryptedChunkOrSyncInfo(doc)) {
    if (doc.e_ === true) {
      if (!doc.data.startsWith(HKDF_CIPHER_HEADER)) throw new UnsupportedCipherFormatError(doc._id);
      return doc;
    }
    const salt = await options.getSalt();
    const data = await encryptHkdfRaw(doc.data, options.passphrase, salt);
    return { ...doc, data, e_: true };
  }
  if (doc.type === "plain" || doc.type === "newnote") {
    return await encryptNoteFields(doc, options);
  }
  return doc;
}

export async function decryptDocFromRemote(doc: CouchDoc, options: HkdfCodecOptions): Promise<CouchDoc> {
  assertEncryptedPolicy(doc, options.acceptUnencryptedContent);
  if (isEncryptedChunkOrSyncInfo(doc) && doc.e_ === true) {
    if (!doc.data.startsWith(HKDF_CIPHER_HEADER)) throw new UnsupportedCipherFormatError(doc._id);
    const salt = await options.getSalt();
    const data = await decryptHkdfRaw(doc.data, options.passphrase, salt);
    const { e_: _dropped, ...rest } = doc;
    return { ...rest, data };
  }
  if (doc.type === "plain" || doc.type === "newnote") {
    return await decryptNoteFields(doc, options);
  }
  return doc;
}
