import xxhashFactory from "xxhash-wasm-102";
import { IdDerivation } from "@/crypto/id-derivation";
import { CouchDoc } from "@/domain/couch-doc";
import type { Settings } from "@/domain/settings";

export * as ChunkId from "@/storage/chunk-id";

export type Generator = (piece: string) => Promise<string>;

export async function generator(encryption: Settings.Encryption): Promise<Generator> {
  if (encryption.kind === "hkdf" && encryption.idKey !== null) {
    const keyed = await IdDerivation.chunkIdGenerator(encryption.idKey);
    return async (piece) => `${CouchDoc.ENCRYPTED_CHUNK_PREFIX}${await keyed(piece)}`;
  }
  const xxhash = await xxhashFactory();
  if (encryption.kind === "none") {
    return async (piece) => {
      const digest = xxhash.h64(`${piece}-${piece.length}`).toString(36);
      return await Promise.resolve(`${CouchDoc.CHUNK_PREFIX}${digest}`);
    };
  }
  const passDigest = xxhash.h64(encryption.passphrase).toString(36);
  return async (piece) => {
    const digest = xxhash.h64(`${piece}-${passDigest}-${piece.length}`).toString(36);
    return await Promise.resolve(`${CouchDoc.ENCRYPTED_CHUNK_PREFIX}${digest}`);
  };
}
