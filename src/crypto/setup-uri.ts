import {
  HKDF_SALTED_ENCRYPTED_PREFIX,
  decryptWithEphemeralSalt,
  encryptWithEphemeralSalt,
} from "octagonal-wheels/encryption/hkdf";
import qrcode from "qrcode-generator";
import { z } from "zod";
import { DEFAULT_KAGAMI_SETTINGS, parseSettings } from "@/domain/settings";
import type { KagamiSettings } from "@/domain/settings";
import { KAGAMI_SETUP_URI_BASE, LEGACY_SETUP_URI_BASE } from "@/domain/types";

const SETUP_URI_WINDOW_MS = 604_800_000;
const SETUP_URI_KEY_VERSION = "v1";
const MIN_VALID_CLOCK_MS = Date.UTC(2020, 0, 1);

const wireSetupPayloadSchema = z.record(z.string(), z.unknown());

export type SetupUriMode = "ephemeral" | "persistent";

export interface EncodedSetupUri {
  readonly uri: string;
  readonly usableUntil: number | null;
}

export function getSetupUriWindowEnd(nowMs = Date.now()): number {
  if (!Number.isFinite(nowMs) || nowMs < MIN_VALID_CLOCK_MS) {
    throw new Error("Device clock is invalid for time-bound Setup URIs.");
  }
  const slot = Math.floor(nowMs / SETUP_URI_WINDOW_MS);
  return (slot + 1) * SETUP_URI_WINDOW_MS;
}

function derivePassphraseForWindow(passphrase: string, slot: number): string {
  return `${SETUP_URI_KEY_VERSION}:${slot}:${passphrase}`;
}

function toWireSetupObject(settings: KagamiSettings) {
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

export async function encodeSetupUri(
  settings: KagamiSettings,
  passphrase: string,
  mode: SetupUriMode = "ephemeral",
  nowMs = Date.now(),
): Promise<EncodedSetupUri> {
  const payload = JSON.stringify(toWireSetupObject(settings));
  if (mode === "ephemeral") {
    const usableUntil = getSetupUriWindowEnd(nowMs);
    const slot = Math.floor(nowMs / SETUP_URI_WINDOW_MS);
    const encrypted = await encryptWithEphemeralSalt(payload, derivePassphraseForWindow(passphrase, slot));
    return { uri: `${KAGAMI_SETUP_URI_BASE}${encodeURIComponent(encrypted)}`, usableUntil };
  }
  const encrypted = await encryptWithEphemeralSalt(payload, passphrase);
  return { uri: `${KAGAMI_SETUP_URI_BASE}${encodeURIComponent(encrypted)}`, usableUntil: null };
}

function extractEncryptedPayload(rawUri: string): string {
  const trimmed = rawUri.trim();
  if (trimmed.startsWith(KAGAMI_SETUP_URI_BASE)) {
    return decodeURIComponent(trimmed.slice(KAGAMI_SETUP_URI_BASE.length));
  }
  if (trimmed.startsWith(LEGACY_SETUP_URI_BASE)) {
    return decodeURIComponent(trimmed.slice(LEGACY_SETUP_URI_BASE.length));
  }
  throw new Error("Setup URI must start with obsidian://setupkagami?settings= or obsidian://setuplivesync?settings=.");
}

async function tryDecryptSetupPayload(encrypted: string, passphrase: string, nowMs: number): Promise<string> {
  if (!encrypted.startsWith(HKDF_SALTED_ENCRYPTED_PREFIX)) {
    throw new Error("Unsupported Setup URI encryption format. Generate a fresh Setup URI.");
  }
  const candidates: string[] = [];
  if (Number.isFinite(nowMs) && nowMs >= MIN_VALID_CLOCK_MS) {
    const slot = Math.floor(nowMs / SETUP_URI_WINDOW_MS);
    candidates.push(derivePassphraseForWindow(passphrase, slot));
  }
  candidates.push(passphrase);
  for (const key of candidates) {
    try {
      return await decryptWithEphemeralSalt(encrypted, key);
    } catch {
      continue;
    }
  }
  throw new Error("Failed to decrypt Setup URI. Check the passphrase or regenerate an expired URI.");
}

export async function decodeSetupUri(rawUri: string, passphrase: string, nowMs = Date.now()): Promise<KagamiSettings> {
  const encrypted = extractEncryptedPayload(rawUri);
  const decrypted = await tryDecryptSetupPayload(encrypted, passphrase, nowMs);
  const parsed = wireSetupPayloadSchema.parse(JSON.parse(decrypted));
  return parseSettings({ ...DEFAULT_KAGAMI_SETTINGS, ...parsed, isConfigured: true });
}

export function renderSetupQrSvg(uri: string): string {
  const qr = qrcode(0, "L");
  qr.addData(uri);
  qr.make();
  return qr.createSvgTag(4);
}
