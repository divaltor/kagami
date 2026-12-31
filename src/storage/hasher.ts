import xxhashFactory from "xxhash-wasm-102";
import type { XXHashAPI } from "xxhash-wasm-102";
import { createKeyedChunkIdGenerator } from "@/crypto/id-derivation";
import type { EncryptionConfig } from "@/domain/settings";
import { CHUNK_PREFIX, ENCRYPTED_CHUNK_PREFIX } from "@/domain/types";

let xxhashPromise: Promise<XXHashAPI> | undefined;

async function getXxhash(): Promise<XXHashAPI> {
  xxhashPromise ??= xxhashFactory();
  return await xxhashPromise;
}

export class ChunkHasher {
  private keyedGenerator:
    | { readonly key: string; readonly fn: Promise<(piece: string) => Promise<string>> }
    | undefined;
  private hashedPassphrase: { readonly passphrase: string; readonly digest: string } | undefined;

  private async getHashedPassphrase(passphrase: string): Promise<string> {
    if (this.hashedPassphrase?.passphrase === passphrase) return this.hashedPassphrase.digest;
    const xxhash = await getXxhash();
    const digest = xxhash.h64(passphrase).toString(36);
    this.hashedPassphrase = { passphrase, digest };
    return digest;
  }

  private async getKeyedGenerator(key: string): Promise<(piece: string) => Promise<string>> {
    if (this.keyedGenerator?.key !== key) {
      this.keyedGenerator = { key, fn: createKeyedChunkIdGenerator(key) };
    }
    return await this.keyedGenerator.fn;
  }

  async hashChunkId(piece: string, encryption: EncryptionConfig): Promise<string> {
    if (encryption.kind === "none") {
      const xxhash = await getXxhash();
      const digest = xxhash.h64(`${piece}-${piece.length}`).toString(36);
      return `${CHUNK_PREFIX}${digest}`;
    }
    if (encryption.idDerivationKey !== undefined) {
      const generate = await this.getKeyedGenerator(encryption.idDerivationKey);
      const digest = await generate(piece);
      return `${ENCRYPTED_CHUNK_PREFIX}${digest}`;
    }
    const xxhash = await getXxhash();
    const passDigest = await this.getHashedPassphrase(encryption.passphrase);
    const digest = xxhash.h64(`${piece}-${passDigest}-${piece.length}`).toString(36);
    return `${ENCRYPTED_CHUNK_PREFIX}${digest}`;
  }

  clearCache(): void {
    this.keyedGenerator = undefined;
    this.hashedPassphrase = undefined;
  }
}
