import { z } from "zod";

export * as Settings from "@/domain/settings";

export const JwtAlgorithm = z.enum(["HS256", "HS512", "ES256", "ES512"]);
export type JwtAlgorithm = z.infer<typeof JwtAlgorithm>;

export const SyncModeKind = z.enum(["live", "periodic", "on-events", "manual"]);
export type SyncModeKind = z.infer<typeof SyncModeKind>;

const DEFAULT_CONFLICT_POLICY = "auto-merge";

export const ConflictPolicy = z.enum([DEFAULT_CONFLICT_POLICY, "newer", "ask"]);
export type ConflictPolicy = z.infer<typeof ConflictPolicy>;

export const Info = z.object({
  isConfigured: z.boolean().catch(false),
  couchDB_URI: z.string().catch(""),
  couchDB_USER: z.string().catch(""),
  couchDB_PASSWORD: z.string().catch(""),
  couchDB_DBNAME: z.string().catch(""),
  couchDB_CustomHeaders: z.string().catch(""),
  useRequestAPI: z.boolean().catch(true),
  useJWT: z.boolean().catch(false),
  jwtAlgorithm: JwtAlgorithm.catch("HS256"),
  jwtKey: z.string().catch(""),
  jwtKid: z.string().catch(""),
  jwtSub: z.string().catch(""),
  jwtExpDuration: z.number().int().min(1).max(1440).catch(5),

  encrypt: z.boolean().catch(true),
  passphrase: z.string().catch(""),
  usePathObfuscation: z.boolean().catch(true),
  idDerivationVersion: z.union([z.literal(0), z.literal(1)]).catch(0),
  idDerivationKey: z.string().catch(""),
  acceptUnencryptedContent: z.boolean().catch(false),

  syncMode: SyncModeKind.catch("live"),
  periodicReplicationInterval: z.number().int().min(5).max(5000).catch(60),
  keepReplicationActiveInBackground: z.boolean().catch(false),
  conflictPolicy: ConflictPolicy.catch(DEFAULT_CONFLICT_POLICY),

  syncIgnoreRegEx: z.string().catch(""),
  syncMaxSizeInMB: z.number().min(0).catch(50),
  useIgnoreFiles: z.boolean().catch(false),
  ignoreFiles: z.string().catch(".gitignore\n.obsidianignore"),
  handleFilenameCaseSensitive: z.boolean().catch(false),
  customChunkSize: z.number().int().min(0).max(50).catch(0),
  minimumChunkSize: z.number().int().min(20).max(10_000).catch(20),

  syncGuardEnabled: z.boolean().catch(true),
  syncGuardMinimumFiles: z.number().int().min(1).catch(20),
  showStatusOnStatusbar: z.boolean().catch(true),
  showVerboseLog: z.boolean().catch(false),
  suspended: z.boolean().catch(false),
});

export type Info = z.infer<typeof Info>;

export const DEFAULT: Info = Info.parse({});

export type SyncMode =
  | { readonly kind: "manual" }
  | { readonly kind: "live" }
  | { readonly kind: "periodic"; readonly intervalMs: number }
  | { readonly kind: "on-events" };

export type Encryption =
  | { readonly kind: "none" }
  | {
      readonly kind: "hkdf";
      readonly passphrase: string;
      readonly obfuscatePaths: boolean;
      readonly idKey: string | null;
      readonly acceptUnencryptedContent: boolean;
    };

const Legacy = z
  .looseObject({
    liveSync: z.boolean().optional(),
    periodicReplication: z.boolean().optional(),
    syncOnSave: z.boolean().optional(),
    syncOnStart: z.boolean().optional(),
    syncOnFileOpen: z.boolean().optional(),
    resolveConflictsByNewerFile: z.boolean().optional(),
    disableMarkdownAutoMerge: z.boolean().optional(),
    syncMode: SyncModeKind.optional(),
    conflictPolicy: ConflictPolicy.optional(),
  })
  .catch({});

type Legacy = z.infer<typeof Legacy>;

export const Stored = Legacy.transform((legacy) =>
  Info.parse({ ...legacy, syncMode: legacySyncMode(legacy), conflictPolicy: legacyConflictPolicy(legacy) }),
);

export function syncMode(settings: Info): SyncMode {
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

export function encryption(settings: Info): Encryption {
  if (!settings.encrypt) return { kind: "none" };
  return {
    kind: "hkdf",
    passphrase: settings.passphrase,
    obfuscatePaths: settings.usePathObfuscation,
    idKey: settings.idDerivationVersion === 1 && settings.idDerivationKey.length > 0 ? settings.idDerivationKey : null,
    acceptUnencryptedContent: settings.acceptUnencryptedContent,
  };
}

export function serverUrl(settings: Info): string {
  const uri = settings.couchDB_URI.trim();
  let end = uri.length;
  while (end > 0 && uri[end - 1] === "/") end--;
  return uri.slice(0, end);
}

export function databaseUrl(settings: Info): string {
  const raw = settings.couchDB_DBNAME.trim();
  let start = 0;
  while (start < raw.length && raw[start] === "/") start++;
  const name = raw.slice(start);
  return name.length === 0 ? serverUrl(settings) : `${serverUrl(settings)}/${name}`;
}

export function isConnected(settings: Info): boolean {
  return settings.isConfigured && settings.couchDB_URI.trim().length > 0 && settings.couchDB_DBNAME.trim().length > 0;
}

export function ignorePatterns(settings: Info): string[] {
  const raw = settings.syncIgnoreRegEx;
  return raw
    .split(raw.includes("|[]|") ? "|[]|" : "\n")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export function joinIgnorePatterns(patterns: readonly string[]): string {
  return patterns.join("|[]|");
}

function legacySyncMode(raw: Legacy): SyncModeKind {
  if (raw.syncMode !== undefined) return raw.syncMode;
  if (raw.liveSync === true) return "live";
  if (raw.periodicReplication === true) return "periodic";
  if (raw.syncOnSave === true || raw.syncOnStart === true || raw.syncOnFileOpen === true) return "on-events";
  if (raw.liveSync === false && raw.periodicReplication === false) return "manual";
  return "live";
}

function legacyConflictPolicy(raw: Legacy): ConflictPolicy {
  if (raw.conflictPolicy !== undefined) return raw.conflictPolicy;
  if (raw.resolveConflictsByNewerFile === true) return "newer";
  if (raw.disableMarkdownAutoMerge === true) return "ask";
  return DEFAULT_CONFLICT_POLICY;
}
