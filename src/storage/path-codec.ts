import { bytesToHex, computeKeyedDocumentId } from "@/crypto/id-derivation";
import { stripLeadingSlashes } from "@/domain/settings";
import type { EncryptionConfig } from "@/domain/settings";
import { OBFUSCATED_ID_PREFIX } from "@/domain/types";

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

const sha256Cache = new Map<string, string>();
const MAX_SHA_CACHE = 2000;

function hasControlCharacter(value: string): boolean {
  for (const char of value) {
    if ((char.codePointAt(0) ?? 0) < 0x20) return true;
  }
  return false;
}

async function sha256Hex(input: string): Promise<string> {
  const cached = sha256Cache.get(input);
  if (cached !== undefined) return cached;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const hex = bytesToHex(new Uint8Array(digest));
  if (sha256Cache.size >= MAX_SHA_CACHE) sha256Cache.clear();
  sha256Cache.set(input, hex);
  return hex;
}

export function normaliseVaultPath(rawPath: string): string {
  return stripLeadingSlashes(rawPath.normalize("NFC"));
}

export function isPlainTextPath(vaultPath: string): boolean {
  const dot = vaultPath.lastIndexOf(".");
  if (dot === -1) return false;
  return TEXT_EXTENSIONS.has(vaultPath.slice(dot + 1).toLowerCase());
}

export function isSafeVaultPath(vaultPath: string): boolean {
  if (vaultPath.length === 0) return false;
  if (FILE_SCHEME_RE.test(vaultPath) || hasControlCharacter(vaultPath) || RESERVED_WINDOWS_RE.test(vaultPath)) {
    return false;
  }
  return !vaultPath.split("/").some((segment) => segment === ".." || segment === ".");
}

export async function pathToDocumentId(
  vaultPath: string,
  encryption: EncryptionConfig,
  caseSensitive: boolean,
): Promise<string> {
  const normalised = normaliseVaultPath(vaultPath);
  const canonical = caseSensitive ? normalised : normalised.toLowerCase();

  if (encryption.kind === "hkdf" && encryption.obfuscatePaths) {
    if (encryption.idDerivationKey !== undefined) {
      const digest = await computeKeyedDocumentId(encryption.idDerivationKey, canonical);
      return `${OBFUSCATED_ID_PREFIX}${digest}`;
    }
    const passHash = await sha256Hex(encryption.passphrase);
    const digest = await sha256Hex(`${passHash}:${canonical}`);
    return `${OBFUSCATED_ID_PREFIX}${digest}`;
  }

  return canonical.startsWith("_") ? `/${canonical}` : canonical;
}

export function documentIdToPath(docId: string, entryPath?: string): string {
  if (entryPath !== undefined && entryPath.length > 0 && !entryPath.startsWith(OBFUSCATED_ID_PREFIX)) {
    return entryPath.startsWith("/") ? entryPath.slice(1) : entryPath;
  }
  if (docId.startsWith(OBFUSCATED_ID_PREFIX)) {
    throw new Error(`Cannot derive path from obfuscated document ID ${docId} without decrypted path metadata.`);
  }
  return docId.startsWith("/") ? docId.slice(1) : docId;
}
