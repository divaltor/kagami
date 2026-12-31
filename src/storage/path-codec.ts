import { bytesToHex, utf8ToBytes } from "@noble/ciphers/utils.js";
import { IdDerivation } from "@/crypto/id-derivation";
import { CouchDoc } from "@/domain/couch-doc";
import type { Settings } from "@/domain/settings";

export * as PathCodec from "@/storage/path-codec";

const TEXT_EXTENSIONS = new Set([
  "md",
  "txt",
  "base",
  "canvas",
  "json",
  "css",
  "js",
  "ts",
  "html",
  "xml",
  "svg",
  "yaml",
  "yml",
  "csv",
  "tex",
  "org",
  "rst",
]);

const RESERVED_WINDOWS_RE = /(?:^|\/)(?:COM\d|LPT\d|CON|PRN|AUX|NUL|CLOCK\$)(?:$|\.)/iu;
const FILE_SCHEME_RE = /^file:/iu;
const MAX_SHA_CACHE = 2000;

const sha256Cache = new Map<string, string>();

export function normalise(rawPath: string): string {
  return rawPath.normalize("NFC").replace(/^\/+/u, "");
}

export function isPlainText(vaultPath: string): boolean {
  const dot = vaultPath.lastIndexOf(".");
  return dot !== -1 && TEXT_EXTENSIONS.has(vaultPath.slice(dot + 1).toLowerCase());
}

export function isSafe(vaultPath: string): boolean {
  if (vaultPath.length === 0) return false;
  if (FILE_SCHEME_RE.test(vaultPath) || hasControlCharacter(vaultPath) || RESERVED_WINDOWS_RE.test(vaultPath)) {
    return false;
  }
  return !vaultPath.split("/").some((segment) => segment === ".." || segment === ".");
}

export async function toDocumentId(
  vaultPath: string,
  encryption: Settings.Encryption,
  caseSensitive: boolean,
): Promise<string> {
  const normalised = normalise(vaultPath);
  const canonical = caseSensitive ? normalised : normalised.toLowerCase();
  if (encryption.kind === "none" || !encryption.obfuscatePaths) {
    return canonical.startsWith("_") ? `/${canonical}` : canonical;
  }
  if (encryption.idKey !== null) {
    return `${CouchDoc.OBFUSCATED_ID_PREFIX}${await IdDerivation.documentId(encryption.idKey, canonical)}`;
  }
  const passHash = await sha256Hex(encryption.passphrase);
  const digest = await sha256Hex(`${passHash}:${canonical}`);
  return `${CouchDoc.OBFUSCATED_ID_PREFIX}${digest}`;
}

export function fromNote(note: CouchDoc.Note): string {
  if (note.path.length > 0 && !note.path.startsWith(CouchDoc.OBFUSCATED_ID_PREFIX)) {
    return note.path.replace(/^\//u, "");
  }
  if (note._id.startsWith(CouchDoc.OBFUSCATED_ID_PREFIX)) {
    throw new Error(`Cannot derive path from obfuscated document ID ${note._id} without decrypted path metadata.`);
  }
  return note._id.replace(/^\//u, "");
}

function hasControlCharacter(value: string): boolean {
  for (const char of value) {
    if ((char.codePointAt(0) ?? 0) < 0x20) return true;
  }
  return false;
}

async function sha256Hex(input: string): Promise<string> {
  const cached = sha256Cache.get(input);
  if (cached !== undefined) return cached;
  const hex = bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8ToBytes(input))));
  if (sha256Cache.size >= MAX_SHA_CACHE) sha256Cache.clear();
  sha256Cache.set(input, hex);
  return hex;
}
