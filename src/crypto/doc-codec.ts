import { z } from "zod";
import { CouchDoc } from "@/domain/couch-doc";
import { Cipher } from "@/crypto/cipher";

export * as DocCodec from "@/crypto/doc-codec";

const ENCRYPTED_META_PREFIX = "/\\:";

const EncryptedMetadata = z.object({
  path: z.string(),
  mtime: z.number(),
  ctime: z.number(),
  size: z.number(),
  children: z.array(z.string()).optional(),
});

export interface Options {
  readonly passphrase: string;
  readonly salt: Uint8Array<ArrayBuffer>;
  readonly acceptUnencryptedContent: boolean;
}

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

export async function encode(doc: CouchDoc.Any, options: Options): Promise<CouchDoc.Any> {
  if (isCipherCarrier(doc)) {
    if (doc.e_ !== true) return { ...doc, data: await encrypt(doc.data, options), e_: true };
    requireHkdf(doc);
    return doc;
  }
  if (CouchDoc.isNote(doc)) return await encodeNote(doc, options);
  return doc;
}

export async function decode(doc: CouchDoc.Any, options: Options): Promise<CouchDoc.Any> {
  assertEncrypted(doc, options.acceptUnencryptedContent);
  if (isCipherCarrier(doc) && doc.e_ === true) {
    requireHkdf(doc);
    const { e_: _dropped, ...rest } = doc;
    return { ...rest, data: await decrypt(doc.data, options) };
  }
  if (CouchDoc.isNote(doc)) return await decodeNote(doc, options);
  return doc;
}

async function encodeNote(doc: CouchDoc.Note, options: Options): Promise<CouchDoc.Note> {
  let next = doc;
  if (next.eden !== undefined && Object.keys(next.eden).length > 0 && next.eden[CouchDoc.EDEN_HKDF_KEY] === undefined) {
    const data = await encrypt(JSON.stringify(next.eden), options);
    next = { ...next, eden: { [CouchDoc.EDEN_HKDF_KEY]: { data, epoch: 999_999 } } };
  }
  if (isObfuscated(next) && !next.path.startsWith(ENCRYPTED_META_PREFIX)) {
    const meta = { path: next.path, mtime: next.mtime, ctime: next.ctime, size: next.size, children: next.children };
    const cipher = await encrypt(JSON.stringify(meta), options);
    next = { ...next, path: `${ENCRYPTED_META_PREFIX}${cipher}`, mtime: 0, ctime: 0, size: 0, children: [] };
  }
  return next;
}

async function decodeNote(doc: CouchDoc.Note, options: Options): Promise<CouchDoc.Note> {
  let next = doc;
  if (isObfuscated(next) && next.path.startsWith(ENCRYPTED_META_PREFIX)) {
    const plain = await decrypt(next.path.slice(ENCRYPTED_META_PREFIX.length), options);
    const meta = EncryptedMetadata.parse(JSON.parse(plain));
    next = { ...next, ...meta, children: meta.children ?? next.children };
  }
  const sealedEden = next.eden?.[CouchDoc.EDEN_HKDF_KEY];
  if (sealedEden !== undefined) {
    next = { ...next, eden: CouchDoc.Eden.parse(JSON.parse(await decrypt(sealedEden.data, options))) };
  }
  return next;
}

async function encrypt(text: string, options: Options): Promise<string> {
  return await Cipher.encrypt(text, options.passphrase, options.salt);
}

async function decrypt(cipher: string, options: Options): Promise<string> {
  return await Cipher.decrypt(cipher, options.passphrase, options.salt);
}

function isCipherCarrier(doc: CouchDoc.Any): doc is CouchDoc.Chunk | CouchDoc.SyncInfo {
  return doc.type === "syncinfo" || (doc.type === "leaf" && doc._id.startsWith(CouchDoc.ENCRYPTED_CHUNK_PREFIX));
}

function requireHkdf(doc: CouchDoc.Chunk | CouchDoc.SyncInfo): void {
  if (!doc.data.startsWith(Cipher.PREFIX)) throw new UnsupportedCipherFormatError(doc._id);
}

function isExempt(doc: CouchDoc.Any): boolean {
  return doc._id.startsWith("_local/") || ("_deleted" in doc && doc._deleted === true);
}

function isObfuscated(doc: CouchDoc.Note): boolean {
  return doc._id.startsWith(CouchDoc.OBFUSCATED_ID_PREFIX);
}

function assertEncrypted(doc: CouchDoc.Any, acceptUnencrypted: boolean): void {
  if (acceptUnencrypted || isExempt(doc)) return;
  if (doc.type === "leaf" && doc._id.startsWith(CouchDoc.CHUNK_PREFIX) && doc.e_ !== true) {
    throw new UnencryptedContentError(doc._id, "chunk");
  }
  if (CouchDoc.isNote(doc) && Object.keys(doc.eden ?? {}).some((key) => key !== CouchDoc.EDEN_HKDF_KEY)) {
    throw new UnencryptedContentError(doc._id, "eden");
  }
}
