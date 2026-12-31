import { SignJWT, importPKCS8 } from "jose";
import { Bytes } from "@/domain/bytes";
import type { Settings } from "@/domain/settings";

export * as CouchAuth from "@/couchdb/auth";

const JWT_REFRESH_MARGIN_SEC = 30;

export interface Jwt {
  readonly kind: "jwt";
  readonly algorithm: Settings.JwtAlgorithm;
  readonly key: string;
  readonly kid: string;
  readonly sub: string;
  readonly expMinutes: number;
}

export type Info =
  | { readonly kind: "none" }
  | { readonly kind: "basic"; readonly username: string; readonly password: string }
  | Jwt;

export function fromSettings(settings: Settings.Info): Info {
  if (settings.useJWT) {
    return {
      kind: "jwt",
      algorithm: settings.jwtAlgorithm,
      key: settings.jwtKey,
      kid: settings.jwtKid,
      sub: settings.jwtSub,
      expMinutes: settings.jwtExpDuration,
    };
  }
  if (settings.couchDB_USER.length === 0 && settings.couchDB_PASSWORD.length === 0) return { kind: "none" };
  return { kind: "basic", username: settings.couchDB_USER, password: settings.couchDB_PASSWORD };
}

export class Provider {
  private signed: { readonly token: string; readonly expiresAtSec: number } | null = null;

  constructor(private readonly info: Info) {}

  async header(): Promise<string | null> {
    switch (this.info.kind) {
      case "none":
        return null;
      case "basic": {
        const credentials = new TextEncoder().encode(`${this.info.username}:${this.info.password}`);
        return `Basic ${Bytes.toBase64(credentials)}`;
      }
      case "jwt":
        return `Bearer ${await this.token(this.info)}`;
    }
  }

  private async token(jwt: Jwt): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000);
    if (this.signed !== null && this.signed.expiresAtSec - nowSec > JWT_REFRESH_MARGIN_SEC) return this.signed.token;
    const sub = jwt.sub.trim();
    if (sub.length === 0) throw new Error("JWT subject (sub) is required.");
    const exp = nowSec + jwt.expMinutes * 60;
    const header =
      jwt.kid.length > 0 ? { alg: jwt.algorithm, typ: "JWT", kid: jwt.kid } : { alg: jwt.algorithm, typ: "JWT" };
    const token = await new SignJWT({ iat: nowSec, exp, sub, "_couchdb.roles": ["_admin"] })
      .setProtectedHeader(header)
      .sign(await signingKey(jwt));
    this.signed = { token, expiresAtSec: exp };
    return token;
  }
}

async function signingKey(jwt: Jwt): Promise<Uint8Array | CryptoKey> {
  const key = jwt.key.trim();
  if (key.length === 0) throw new Error("JWT key is required.");
  switch (jwt.algorithm) {
    case "HS256":
    case "HS512":
      return Bytes.fromBase64(key);
    case "ES256":
    case "ES512":
      return await importPKCS8(key, jwt.algorithm);
  }
}
