import qrcode from "qrcode-generator";
import { z } from "zod";
import { Settings } from "@/domain/settings";
import { Cipher } from "@/crypto/cipher";

export * as SetupUri from "@/crypto/setup-uri";

export const PROTOCOL = "setupkagami";
export const LEGACY_PROTOCOL = "setuplivesync";
export const BASE = `obsidian://${PROTOCOL}?settings=`;
export const LEGACY_BASE = `obsidian://${LEGACY_PROTOCOL}?settings=`;

const WINDOW_MS = 604_800_000;
const KEY_VERSION = "v1";
const MIN_VALID_CLOCK_MS = Date.UTC(2020, 0, 1);

const WirePayload = z.record(z.string(), z.unknown());

const SaltedCipher = z
  .string()
  .startsWith(Cipher.SALTED_PREFIX, "Unsupported Setup URI encryption format. Generate a fresh Setup URI.");

const SaltedPayload = z.codec(z.string(), SaltedCipher, {
  decode: (raw) => {
    const trimmed = raw.trim();
    const decoded =
      trimmed.startsWith(Cipher.SALTED_PREFIX) || trimmed.includes("&")
        ? trimmed
        : (new URLSearchParams(`s=${trimmed}`).get("s") ?? trimmed);
    return decoded.startsWith(Cipher.SALTED_PREFIX) ? decoded.replaceAll(" ", "+") : decoded;
  },
  encode: (cipher) => cipher,
});

const SetupUrl = z.url({
  protocol: /^obsidian$/u,
  hostname: new RegExp(`^(?:${PROTOCOL}|${LEGACY_PROTOCOL})$`, "iu"),
  error: `Setup URI must start with ${BASE} or ${LEGACY_BASE}.`,
});

const Uri = z
  .codec(SetupUrl, z.string().min(1, "Setup URI must include a non-empty settings parameter."), {
    decode: (uri) => new URL(uri).searchParams.get("settings") ?? "",
    encode: (payload) => `${BASE}${encodeURIComponent(payload)}`,
  })
  .pipe(SaltedPayload);

export interface Encoded {
  readonly uri: string;
  readonly usableUntil: number;
}

export async function encode(settings: Settings.Info, passphrase: string, nowMs = Date.now()): Promise<Encoded> {
  const slot = windowSlot(nowMs);
  if (slot === null) throw new Error("Device clock is invalid for time-bound Setup URIs.");
  const encrypted = await Cipher.encryptSalted(JSON.stringify(toWire(settings)), windowPassphrase(passphrase, slot));
  return { uri: Uri.encode(encrypted), usableUntil: (slot + 1) * WINDOW_MS };
}

export async function decode(rawUri: string, passphrase: string, nowMs = Date.now()): Promise<Settings.Info> {
  return await decryptAndParse(decodeOrThrow(Uri, rawUri.trim()), passphrase, nowMs);
}

export async function decodePayload(
  rawPayload: string,
  passphrase: string,
  nowMs = Date.now(),
): Promise<Settings.Info> {
  return await decryptAndParse(decodeOrThrow(SaltedPayload, rawPayload), passphrase, nowMs);
}

export function qrSvg(uri: string): string {
  const qr = qrcode(0, "L");
  qr.addData(uri);
  qr.make();
  return qr.createSvgTag({ scalable: true });
}

function windowSlot(nowMs: number): number | null {
  return Number.isFinite(nowMs) && nowMs >= MIN_VALID_CLOCK_MS ? Math.floor(nowMs / WINDOW_MS) : null;
}

function windowPassphrase(passphrase: string, slot: number): string {
  return `${KEY_VERSION}:${slot}:${passphrase}`;
}

function decodeOrThrow(codec: z.ZodType<string, string>, input: string): string {
  const parsed = codec.safeDecode(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid Setup URI.");
  return parsed.data;
}

async function decryptAndParse(encrypted: string, passphrase: string, nowMs: number): Promise<Settings.Info> {
  const decrypted = await decryptPayload(encrypted, passphrase, nowMs);
  return Settings.Stored.parse({ ...WirePayload.parse(JSON.parse(decrypted)), isConfigured: true });
}

async function decryptPayload(encrypted: string, passphrase: string, nowMs: number): Promise<string> {
  const slot = windowSlot(nowMs);
  const candidates = slot === null ? [passphrase] : [windowPassphrase(passphrase, slot), passphrase];
  for (const key of candidates) {
    try {
      return await Cipher.decryptSalted(encrypted, key);
    } catch {
      continue;
    }
  }
  throw new Error("Failed to decrypt Setup URI. Check the passphrase or regenerate an expired URI.");
}

function toWire(settings: Settings.Info) {
  return {
    couchDB_URI: settings.couchDB_URI,
    couchDB_USER: settings.couchDB_USER,
    couchDB_PASSWORD: settings.couchDB_PASSWORD,
    couchDB_DBNAME: settings.couchDB_DBNAME,
    couchDB_CustomHeaders: settings.couchDB_CustomHeaders,
    useRequestAPI: settings.useRequestAPI,
    useJWT: settings.useJWT,
    jwtAlgorithm: settings.jwtAlgorithm,
    jwtKey: settings.jwtKey,
    jwtKid: settings.jwtKid,
    jwtSub: settings.jwtSub,
    jwtExpDuration: settings.jwtExpDuration,
    encrypt: settings.encrypt,
    passphrase: settings.passphrase,
    usePathObfuscation: settings.usePathObfuscation,
    idDerivationVersion: settings.idDerivationVersion,
    idDerivationKey: settings.idDerivationKey,
    liveSync: settings.syncMode === "live",
    periodicReplication: settings.syncMode === "periodic",
    periodicReplicationInterval: settings.periodicReplicationInterval,
    syncOnSave: settings.syncMode === "on-events",
    syncOnStart: settings.syncMode === "on-events",
    syncOnFileOpen: settings.syncMode === "on-events",
    resolveConflictsByNewerFile: settings.conflictPolicy === "newer",
    disableMarkdownAutoMerge: settings.conflictPolicy === "ask",
    syncIgnoreRegEx: settings.syncIgnoreRegEx,
    syncMaxSizeInMB: settings.syncMaxSizeInMB,
    useIgnoreFiles: settings.useIgnoreFiles,
    ignoreFiles: settings.ignoreFiles,
    handleFilenameCaseSensitive: settings.handleFilenameCaseSensitive,
    customChunkSize: settings.customChunkSize,
    minimumChunkSize: settings.minimumChunkSize,
    syncMode: settings.syncMode,
    conflictPolicy: settings.conflictPolicy,
    isConfigured: true,
  };
}
