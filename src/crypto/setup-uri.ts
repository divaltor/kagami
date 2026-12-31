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

export interface Encoded {
  readonly uri: string;
  readonly usableUntil: number;
}

export async function encode(settings: Settings.Info, passphrase: string, nowMs = Date.now()): Promise<Encoded> {
  const slot = windowSlot(nowMs);
  if (slot === null) throw new Error("Device clock is invalid for time-bound Setup URIs.");
  const encrypted = await Cipher.encryptSalted(JSON.stringify(toWire(settings)), windowPassphrase(passphrase, slot));
  return { uri: `${BASE}${encodeURIComponent(encrypted)}`, usableUntil: (slot + 1) * WINDOW_MS };
}

export async function decode(rawUri: string, passphrase: string, nowMs = Date.now()): Promise<Settings.Info> {
  const decrypted = await decryptPayload(extractPayload(rawUri), passphrase, nowMs);
  return Settings.Stored.parse({ ...WirePayload.parse(JSON.parse(decrypted)), isConfigured: true });
}

export function qrSvg(uri: string): string {
  const qr = qrcode(0, "L");
  qr.addData(uri);
  qr.make();
  return qr.createSvgTag(4);
}

function windowSlot(nowMs: number): number | null {
  return Number.isFinite(nowMs) && nowMs >= MIN_VALID_CLOCK_MS ? Math.floor(nowMs / WINDOW_MS) : null;
}

function windowPassphrase(passphrase: string, slot: number): string {
  return `${KEY_VERSION}:${slot}:${passphrase}`;
}

function extractPayload(rawUri: string): string {
  const trimmed = rawUri.trim();
  const base = [BASE, LEGACY_BASE].find((prefix) => trimmed.startsWith(prefix));
  if (base === undefined) throw new Error(`Setup URI must start with ${BASE} or ${LEGACY_BASE}.`);
  return decodeURIComponent(trimmed.slice(base.length));
}

async function decryptPayload(encrypted: string, passphrase: string, nowMs: number): Promise<string> {
  if (!encrypted.startsWith(Cipher.SALTED_PREFIX)) {
    throw new Error("Unsupported Setup URI encryption format. Generate a fresh Setup URI.");
  }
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
