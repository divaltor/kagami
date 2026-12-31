import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/ciphers/utils.js";
import xxhashFactory from "xxhash-wasm-102";
import { z } from "zod";

export * as IdDerivation from "@/crypto/id-derivation";

export const RECOVERY_CODE_PREFIX = "sls-id-v1:";

const SOURCE_SALT = utf8ToBytes("self-hosted-livesync:id-source:v1");
const SOURCE_ITERATIONS = 310_000;
const CHUNK_KEY_CONTEXT = utf8ToBytes("self-hosted-livesync:id-v1:chunk-key:xxhash64");
const CHUNK_ID_PREFIX = "self-hosted-livesync:id-v1:chunk:xxhash64\0";
const DOCUMENT_ID_PREFIX = "self-hosted-livesync:id-v1:document\0";

const INVALID_KEY_MESSAGE = "The configured ID key is invalid.";
const HexKey = z.string().regex(/^[0-9a-f]{64}$/u, INVALID_KEY_MESSAGE);
const RecoveryCode = z.codec(z.string().startsWith(RECOVERY_CODE_PREFIX), HexKey, {
  decode: (code) => code.slice(RECOVERY_CODE_PREFIX.length),
  encode: (key) => `${RECOVERY_CODE_PREFIX}${key}`,
});

export function isValidKey(key: string): boolean {
  return HexKey.safeParse(key).success;
}

export function recoveryCode(key: string): string {
  const encoded = RecoveryCode.safeEncode(key);
  if (!encoded.success) throw new Error(encoded.error.issues[0]?.message ?? INVALID_KEY_MESSAGE);
  return encoded.data;
}

export async function importKey(input: string): Promise<string> {
  const candidate = input.trim();
  if (candidate.startsWith(RECOVERY_CODE_PREFIX)) {
    const parsed = RecoveryCode.safeDecode(candidate);
    if (!parsed.success) throw new Error("The ID recovery code is invalid.");
    return parsed.data;
  }
  if (candidate.startsWith("sls-id-v")) throw new Error("The ID recovery code version is unsupported.");
  if (input.length === 0) throw new Error("An ID source is required.");
  const material = await crypto.subtle.importKey("raw", utf8ToBytes(input.normalize("NFC")), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: SOURCE_SALT, iterations: SOURCE_ITERATIONS },
    material,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

export async function documentId(key: string, normalisedPath: string): Promise<string> {
  const hmacKey = await importHmacKey(hexToBytes(requireKey(key)));
  return bytesToHex(await sign(hmacKey, utf8ToBytes(`${DOCUMENT_ID_PREFIX}${normalisedPath}`)));
}

export async function chunkIdGenerator(key: string): Promise<(piece: string) => Promise<string>> {
  const masterKey = await importHmacKey(hexToBytes(requireKey(key)));
  const chunkKey = await importHmacKey(await sign(masterKey, CHUNK_KEY_CONTEXT));
  const xxhash = await xxhashFactory();
  return async (piece) => {
    const digest = xxhash.h64(piece).toString(16).padStart(16, "0");
    return bytesToHex(await sign(chunkKey, utf8ToBytes(CHUNK_ID_PREFIX + digest)));
  };
}

function requireKey(key: string): string {
  const parsed = HexKey.safeParse(key);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? INVALID_KEY_MESSAGE);
  return parsed.data;
}

async function importHmacKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function sign(key: CryptoKey, payload: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, payload));
}
