import { SignJWT, importPKCS8 } from "jose";
import type { CouchAuth, JwtAlgorithm } from "@/domain/settings";
import { bytesToBase64 } from "@/storage/chunker";

interface CachedJwt {
  readonly token: string;
  readonly expiresAtSec: number;
  readonly cacheKey: string;
}

export class CouchAuthProvider {
  private cachedJwt: CachedJwt | undefined;

  async getAuthorizationHeader(auth: CouchAuth): Promise<string> {
    switch (auth.kind) {
      case "none":
        return "";
      case "basic": {
        const bytes = new TextEncoder().encode(`${auth.username}:${auth.password}`);
        return `Basic ${bytesToBase64(bytes)}`;
      }
      case "jwt": {
        const token = await this.getJwtToken(auth);
        return `Bearer ${token}`;
      }
    }
  }

  private async getJwtToken(auth: Extract<CouchAuth, { kind: "jwt" }>): Promise<string> {
    const cacheKey = `${auth.algorithm}:${auth.kid}:${auth.sub}:${auth.key}`;
    const nowSec = Math.floor(Date.now() / 1000);
    if (this.cachedJwt?.cacheKey === cacheKey && this.cachedJwt.expiresAtSec - nowSec > 30) {
      return this.cachedJwt.token;
    }
    const sub = auth.sub.trim();
    if (sub.length === 0) throw new Error("JWT subject (sub) is required.");
    const cryptoKey = await importJwtKey(auth.algorithm, auth.key);
    const exp = nowSec + auth.expMinutes * 60;
    const header =
      auth.kid.length > 0
        ? { alg: auth.algorithm, typ: "JWT" as const, kid: auth.kid }
        : { alg: auth.algorithm, typ: "JWT" as const };
    const token = await new SignJWT({ iat: nowSec, exp, sub, "_couchdb.roles": ["_admin"] })
      .setProtectedHeader(header)
      .sign(cryptoKey);
    this.cachedJwt = { token, expiresAtSec: exp, cacheKey };
    return token;
  }
}

async function importJwtKey(algorithm: JwtAlgorithm, rawKey: string): Promise<Uint8Array | CryptoKey> {
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) throw new Error("JWT key is required.");
  switch (algorithm) {
    case "HS256":
    case "HS512": {
      const binary = atob(trimmed);
      const bytes = new Uint8Array(new ArrayBuffer(binary.length));
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.codePointAt(i) ?? 0;
      return bytes;
    }
    case "ES256":
    case "ES512":
      return await importPKCS8(trimmed, algorithm);
  }
}

export function parseCustomHeaders(raw: string): Map<string, string> {
  const headers = new Map<string, string>();
  for (const line of raw.split(/\r?\n/u)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (name.length > 0 && value.length > 0) headers.set(name, value);
  }
  return headers;
}
