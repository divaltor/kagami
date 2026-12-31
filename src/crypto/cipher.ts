import { gcm } from "@noble/ciphers/aes.js";
import { bytesToHex, bytesToUtf8, concatBytes, randomBytes, utf8ToBytes } from "@noble/ciphers/utils.js";
import { Bytes } from "@/domain/bytes";

export * as Cipher from "@/crypto/cipher";

export const PREFIX = "%=";
export const SALTED_PREFIX = "%$";

const IV_LENGTH = 12;
const HKDF_SALT_LENGTH = 32;
const PBKDF2_SALT_LENGTH = 32;
const PBKDF2_ITERATIONS = 310_000;
const MAX_MASTER_KEYS = 10;

const masterKeys = new Map<string, Promise<CryptoKey>>();

export async function encrypt(text: string, passphrase: string, pbkdf2Salt: Uint8Array<ArrayBuffer>): Promise<string> {
  return `${PREFIX}${Bytes.toBase64(await seal(utf8ToBytes(text), passphrase, pbkdf2Salt))}`;
}

export async function decrypt(
  cipher: string,
  passphrase: string,
  pbkdf2Salt: Uint8Array<ArrayBuffer>,
): Promise<string> {
  if (!cipher.startsWith(PREFIX)) throw new Error(`Expected ciphertext to start with '${PREFIX}'.`);
  return bytesToUtf8(await open(Bytes.fromBase64(cipher.slice(PREFIX.length)), passphrase, pbkdf2Salt));
}

export async function encryptSalted(text: string, passphrase: string): Promise<string> {
  const pbkdf2Salt = randomBytes(PBKDF2_SALT_LENGTH);
  const sealed = await seal(utf8ToBytes(text), passphrase, pbkdf2Salt);
  return `${SALTED_PREFIX}${Bytes.toBase64(concatBytes(pbkdf2Salt, sealed))}`;
}

export async function decryptSalted(cipher: string, passphrase: string): Promise<string> {
  if (!cipher.startsWith(SALTED_PREFIX)) throw new Error(`Expected ciphertext to start with '${SALTED_PREFIX}'.`);
  const bytes = Bytes.fromBase64(cipher.slice(SALTED_PREFIX.length));
  return bytesToUtf8(await open(bytes.slice(PBKDF2_SALT_LENGTH), passphrase, bytes.slice(0, PBKDF2_SALT_LENGTH)));
}

async function seal(
  plain: Uint8Array,
  passphrase: string,
  pbkdf2Salt: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = randomBytes(IV_LENGTH);
  const hkdfSalt = randomBytes(HKDF_SALT_LENGTH);
  const key = await deriveKey(passphrase, pbkdf2Salt, hkdfSalt);
  return concatBytes(iv, hkdfSalt, gcm(key, iv).encrypt(plain));
}

async function open(
  sealed: Uint8Array<ArrayBuffer>,
  passphrase: string,
  pbkdf2Salt: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array> {
  if (sealed.length < IV_LENGTH + HKDF_SALT_LENGTH) throw new Error("Ciphertext is too short.");
  const iv = sealed.slice(0, IV_LENGTH);
  const hkdfSalt = sealed.slice(IV_LENGTH, IV_LENGTH + HKDF_SALT_LENGTH);
  const key = await deriveKey(passphrase, pbkdf2Salt, hkdfSalt);
  return gcm(key, iv).decrypt(sealed.slice(IV_LENGTH + HKDF_SALT_LENGTH));
}

async function deriveKey(
  passphrase: string,
  pbkdf2Salt: Uint8Array<ArrayBuffer>,
  hkdfSalt: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array> {
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", salt: hkdfSalt, info: new Uint8Array(), hash: "SHA-256" },
    await masterKey(passphrase, pbkdf2Salt),
    256,
  );
  return new Uint8Array(bits);
}

async function masterKey(passphrase: string, pbkdf2Salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const cacheKey = `${passphrase}-${bytesToHex(pbkdf2Salt)}`;
  const cached = masterKeys.get(cacheKey);
  if (cached !== undefined) return await cached;
  if (masterKeys.size >= MAX_MASTER_KEYS) masterKeys.clear();
  const derived = derivePbkdf2(passphrase, pbkdf2Salt);
  masterKeys.set(cacheKey, derived);
  return await derived;
}

async function derivePbkdf2(passphrase: string, pbkdf2Salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", utf8ToBytes(passphrase), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: pbkdf2Salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    material,
    256,
  );
  return await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveBits"]);
}
