import { z } from "zod";

export const jwtAlgorithmSchema = z.enum(["HS256", "HS512", "ES256", "ES512"]);
export type JwtAlgorithm = z.infer<typeof jwtAlgorithmSchema>;

export const syncModeKindSchema = z.enum(["live", "periodic", "on-events", "manual"]);
export type SyncModeKind = z.infer<typeof syncModeKindSchema>;

const DEFAULT_CONFLICT_POLICY = "auto-merge" as const;
export const conflictPolicySchema = z.enum([DEFAULT_CONFLICT_POLICY, "newer", "ask"]);
export type ConflictPolicy = z.infer<typeof conflictPolicySchema>;

export const kagamiSettingsSchema = z.object({
  isConfigured: z.boolean().default(false),
  couchDB_URI: z.string().default(""),
  couchDB_USER: z.string().default(""),
  couchDB_PASSWORD: z.string().default(""),
  couchDB_DBNAME: z.string().default(""),
  couchDB_CustomHeaders: z.string().default(""),
  useRequestAPI: z.boolean().default(true),
  useJWT: z.boolean().default(false),
  jwtAlgorithm: jwtAlgorithmSchema.default("HS256"),
  jwtKey: z.string().default(""),
  jwtKid: z.string().default(""),
  jwtSub: z.string().default(""),
  jwtExpDuration: z.number().int().min(1).max(1440).default(5),

  encrypt: z.boolean().default(true),
  passphrase: z.string().default(""),
  usePathObfuscation: z.boolean().default(true),
  idDerivationVersion: z.union([z.literal(0), z.literal(1)]).default(0),
  idDerivationKey: z.string().default(""),
  acceptUnencryptedContent: z.boolean().default(false),

  syncMode: syncModeKindSchema.default("live"),
  periodicReplicationInterval: z.number().int().min(5).max(5000).default(60),
  keepReplicationActiveInBackground: z.boolean().default(false),
  conflictPolicy: conflictPolicySchema.default(DEFAULT_CONFLICT_POLICY),

  syncIgnoreRegEx: z.string().default(""),
  syncMaxSizeInMB: z.number().min(0).default(50),
  useIgnoreFiles: z.boolean().default(false),
  ignoreFiles: z.string().default(".gitignore\n.obsidianignore"),
  handleFilenameCaseSensitive: z.boolean().default(false),
  customChunkSize: z.number().int().min(0).max(50).default(0),
  minimumChunkSize: z.number().int().min(20).max(10_000).default(20),

  syncGuardEnabled: z.boolean().default(true),
  syncGuardMinimumFiles: z.number().int().min(1).default(20),
  showStatusOnStatusbar: z.boolean().default(true),
  showVerboseLog: z.boolean().default(false),
  suspended: z.boolean().default(false),
});

export type KagamiSettings = z.infer<typeof kagamiSettingsSchema>;

export const DEFAULT_KAGAMI_SETTINGS: KagamiSettings = kagamiSettingsSchema.parse({});

export type SyncMode =
  | { readonly kind: "manual" }
  | { readonly kind: "live" }
  | { readonly kind: "periodic"; readonly intervalMs: number }
  | { readonly kind: "on-events" };

export type CouchAuth =
  | { readonly kind: "none" }
  | { readonly kind: "basic"; readonly username: string; readonly password: string }
  | {
      readonly kind: "jwt";
      readonly algorithm: JwtAlgorithm;
      readonly key: string;
      readonly kid: string;
      readonly sub: string;
      readonly expMinutes: number;
    };

export type EncryptionConfig =
  | { readonly kind: "none" }
  | {
      readonly kind: "hkdf";
      readonly passphrase: string;
      readonly obfuscatePaths: boolean;
      readonly idDerivationKey?: string;
      readonly acceptUnencryptedContent: boolean;
    };

export function resolveSyncMode(settings: KagamiSettings): SyncMode {
  switch (settings.syncMode) {
    case "live":
      return { kind: "live" };
    case "periodic":
      return { kind: "periodic", intervalMs: settings.periodicReplicationInterval * 1000 };
    case "on-events":
      return { kind: "on-events" };
    case "manual":
      return { kind: "manual" };
  }
}

export function resolveCouchAuth(settings: KagamiSettings): CouchAuth {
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
  if (settings.couchDB_USER.length === 0 && settings.couchDB_PASSWORD.length === 0) {
    return { kind: "none" };
  }
  return {
    kind: "basic",
    username: settings.couchDB_USER,
    password: settings.couchDB_PASSWORD,
  };
}

export function resolveEncryptionConfig(settings: KagamiSettings): EncryptionConfig {
  if (!settings.encrypt) return { kind: "none" };
  const base = {
    kind: "hkdf" as const,
    passphrase: settings.passphrase,
    obfuscatePaths: settings.usePathObfuscation,
    acceptUnencryptedContent: settings.acceptUnencryptedContent,
  };
  if (settings.idDerivationVersion === 1 && settings.idDerivationKey.length > 0) {
    return { ...base, idDerivationKey: settings.idDerivationKey };
  }
  return base;
}

const legacyRawSchema = z
  .looseObject({
    liveSync: z.boolean().optional(),
    periodicReplication: z.boolean().optional(),
    syncOnSave: z.boolean().optional(),
    syncOnStart: z.boolean().optional(),
    syncOnFileOpen: z.boolean().optional(),
    resolveConflictsByNewerFile: z.boolean().optional(),
    disableMarkdownAutoMerge: z.boolean().optional(),
    syncMode: syncModeKindSchema.optional(),
    conflictPolicy: conflictPolicySchema.optional(),
  })
  .catch({});

const resilientSettingsSchema = z.object({
  isConfigured: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.isConfigured),
  couchDB_URI: z.string().catch(DEFAULT_KAGAMI_SETTINGS.couchDB_URI),
  couchDB_USER: z.string().catch(DEFAULT_KAGAMI_SETTINGS.couchDB_USER),
  couchDB_PASSWORD: z.string().catch(DEFAULT_KAGAMI_SETTINGS.couchDB_PASSWORD),
  couchDB_DBNAME: z.string().catch(DEFAULT_KAGAMI_SETTINGS.couchDB_DBNAME),
  couchDB_CustomHeaders: z.string().catch(DEFAULT_KAGAMI_SETTINGS.couchDB_CustomHeaders),
  useRequestAPI: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.useRequestAPI),
  useJWT: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.useJWT),
  jwtAlgorithm: jwtAlgorithmSchema.catch(DEFAULT_KAGAMI_SETTINGS.jwtAlgorithm),
  jwtKey: z.string().catch(DEFAULT_KAGAMI_SETTINGS.jwtKey),
  jwtKid: z.string().catch(DEFAULT_KAGAMI_SETTINGS.jwtKid),
  jwtSub: z.string().catch(DEFAULT_KAGAMI_SETTINGS.jwtSub),
  jwtExpDuration: z.number().int().min(1).max(1440).catch(DEFAULT_KAGAMI_SETTINGS.jwtExpDuration),
  encrypt: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.encrypt),
  passphrase: z.string().catch(DEFAULT_KAGAMI_SETTINGS.passphrase),
  usePathObfuscation: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.usePathObfuscation),
  idDerivationVersion: z.union([z.literal(0), z.literal(1)]).catch(DEFAULT_KAGAMI_SETTINGS.idDerivationVersion),
  idDerivationKey: z.string().catch(DEFAULT_KAGAMI_SETTINGS.idDerivationKey),
  acceptUnencryptedContent: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.acceptUnencryptedContent),
  syncMode: syncModeKindSchema.catch(DEFAULT_KAGAMI_SETTINGS.syncMode),
  periodicReplicationInterval: z
    .number()
    .int()
    .min(5)
    .max(5000)
    .catch(DEFAULT_KAGAMI_SETTINGS.periodicReplicationInterval),
  keepReplicationActiveInBackground: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.keepReplicationActiveInBackground),
  conflictPolicy: conflictPolicySchema.catch(DEFAULT_CONFLICT_POLICY),
  syncIgnoreRegEx: z.string().catch(DEFAULT_KAGAMI_SETTINGS.syncIgnoreRegEx),
  syncMaxSizeInMB: z.number().min(0).catch(DEFAULT_KAGAMI_SETTINGS.syncMaxSizeInMB),
  useIgnoreFiles: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.useIgnoreFiles),
  ignoreFiles: z.string().catch(DEFAULT_KAGAMI_SETTINGS.ignoreFiles),
  handleFilenameCaseSensitive: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.handleFilenameCaseSensitive),
  customChunkSize: z.number().int().min(0).max(50).catch(DEFAULT_KAGAMI_SETTINGS.customChunkSize),
  minimumChunkSize: z.number().int().min(20).max(10_000).catch(DEFAULT_KAGAMI_SETTINGS.minimumChunkSize),
  syncGuardEnabled: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.syncGuardEnabled),
  syncGuardMinimumFiles: z.number().int().min(1).catch(DEFAULT_KAGAMI_SETTINGS.syncGuardMinimumFiles),
  showStatusOnStatusbar: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.showStatusOnStatusbar),
  showVerboseLog: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.showVerboseLog),
  suspended: z.boolean().catch(DEFAULT_KAGAMI_SETTINGS.suspended),
});

function inferLegacySyncMode(raw: z.infer<typeof legacyRawSchema>): SyncModeKind {
  if (raw.syncMode !== undefined) return raw.syncMode;
  if (raw.liveSync === true) return "live";
  if (raw.periodicReplication === true) return "periodic";
  if (raw.syncOnSave === true || raw.syncOnStart === true || raw.syncOnFileOpen === true) return "on-events";
  if (raw.liveSync === false && raw.periodicReplication === false) return "manual";
  return "live";
}

function inferLegacyConflictPolicy(raw: z.infer<typeof legacyRawSchema>): ConflictPolicy {
  if (raw.conflictPolicy !== undefined) return raw.conflictPolicy;
  if (raw.resolveConflictsByNewerFile === true) return "newer";
  if (raw.disableMarkdownAutoMerge === true) return "ask";
  return DEFAULT_CONFLICT_POLICY;
}

export type RawSettingsInput = z.input<typeof legacyRawSchema> | null | undefined;

export function parseSettings(raw: RawSettingsInput): KagamiSettings {
  const legacy = legacyRawSchema.parse(raw);
  return resilientSettingsSchema.parse({
    ...legacy,
    syncMode: inferLegacySyncMode(legacy),
    conflictPolicy: inferLegacyConflictPolicy(legacy),
  });
}

export function splitIgnorePatterns(raw: string): string[] {
  if (raw.length === 0) return [];
  const separator = raw.includes("|[]|") ? "|[]|" : "\n";
  const result: string[] = [];
  for (const part of raw.split(separator)) {
    const trimmed = part.trim();
    if (trimmed.length > 0) result.push(trimmed);
  }
  return result;
}

export function joinIgnorePatterns(patterns: readonly string[]): string {
  return patterns.join("|[]|");
}

export function stripTrailingSlashes(input: string): string {
  let end = input.length;
  while (end > 0 && input[end - 1] === "/") end--;
  return input.slice(0, end);
}

export function stripLeadingSlashes(input: string): string {
  let start = 0;
  while (start < input.length && input[start] === "/") start++;
  return input.slice(start);
}

export function getCouchDbUrl(settings: KagamiSettings): string {
  const base = stripTrailingSlashes(settings.couchDB_URI.trim());
  const dbName = stripLeadingSlashes(settings.couchDB_DBNAME.trim());
  return dbName.length === 0 ? base : `${base}/${dbName}`;
}

export function isConnectionConfigured(settings: KagamiSettings): boolean {
  return settings.isConfigured && settings.couchDB_URI.trim().length > 0 && settings.couchDB_DBNAME.trim().length > 0;
}
