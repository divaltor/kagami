import xxhashFactory from "xxhash-wasm-102";

export const ID_DERIVATION_VERSION = 1;
export const ID_RECOVERY_CODE_PREFIX = "sls-id-v1:";

const SOURCE_SALT = new TextEncoder().encode("self-hosted-livesync:id-source:v1");
const SOURCE_ITERATIONS = 310_000;
const HEX_KEY_RE = /^[0-9a-f]{64}$/u;
const CHUNK_KEY_CONTEXT = new TextEncoder().encode("self-hosted-livesync:id-v1:chunk-key:xxhash64");
const CHUNK_ID_PREFIX = "self-hosted-livesync:id-v1:chunk:xxhash64\0";
const INVALID_ID_KEY_MSG = "The configured ID key is invalid.";

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/iu.test(hex)) {
    throw new Error("Invalid hex string.");
  }
  const bytes = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function isValidIdKey(key: string): boolean {
  return HEX_KEY_RE.test(key);
}

export async function deriveIdKey(source: string): Promise<string> {
  if (source.length === 0) throw new Error("An ID source is required.");
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(source.normalize("NFC")),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: SOURCE_SALT, iterations: SOURCE_ITERATIONS },
    keyMaterial,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

export function formatIdRecoveryCode(key: string): string {
  if (!HEX_KEY_RE.test(key)) throw new Error(INVALID_ID_KEY_MSG);
  return `${ID_RECOVERY_CODE_PREFIX}${key}`;
}

export async function deriveOrImportIdKey(input: string): Promise<string> {
  const candidate = input.trim();
  if (candidate.startsWith(ID_RECOVERY_CODE_PREFIX)) {
    const key = candidate.slice(ID_RECOVERY_CODE_PREFIX.length);
    if (!HEX_KEY_RE.test(key)) throw new Error("The ID recovery code is invalid.");
    return key;
  }
  if (candidate.startsWith("sls-id-v")) {
    throw new Error("The ID recovery code version is unsupported.");
  }
  return await deriveIdKey(input);
}

export async function computeKeyedDocumentId(key: string, normalisedPath: string): Promise<string> {
  if (!HEX_KEY_RE.test(key)) throw new Error(INVALID_ID_KEY_MSG);
  const hmacKey = await globalThis.crypto.subtle.importKey(
    "raw",
    hexToBytes(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const payload = new TextEncoder().encode(`self-hosted-livesync:id-v1:document\0${normalisedPath}`);
  const digest = await globalThis.crypto.subtle.sign("HMAC", hmacKey, payload);
  return bytesToHex(new Uint8Array(digest));
}

export async function createKeyedChunkIdGenerator(key: string): Promise<(piece: string) => Promise<string>> {
  if (!HEX_KEY_RE.test(key)) throw new Error(INVALID_ID_KEY_MSG);
  const masterKey = await globalThis.crypto.subtle.importKey(
    "raw",
    hexToBytes(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const derived = await globalThis.crypto.subtle.sign("HMAC", masterKey, CHUNK_KEY_CONTEXT);
  const chunkKey = await globalThis.crypto.subtle.importKey("raw", derived, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const xxhash = await xxhashFactory();
  const encoder = new TextEncoder();
  return async (piece: string) => {
    const digest = xxhash.h64(piece).toString(16).padStart(16, "0");
    const sig = await globalThis.crypto.subtle.sign("HMAC", chunkKey, encoder.encode(CHUNK_ID_PREFIX + digest));
    return bytesToHex(new Uint8Array(sig));
  };
}
