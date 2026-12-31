import { z } from "zod";

export const VERSION_DOC_ID = "obsydian_livesync_version";
export const MILESTONE_DOC_ID = "_local/obsydian_livesync_milestone";
export const REMOTE_MILESTONE_DOC_ID = "obsydian_livesync_milestone";
export const NODE_INFO_DOC_ID = "_local/obsydian_livesync_nodeinfo";
export const SYNC_INFO_DOC_ID = "syncinfo";
export const SYNC_PARAMS_DOC_ID = "_local/obsidian_livesync_sync_parameters";
export const REMOTE_SYNC_PARAMS_DOC_ID = "sync-parameters";

export const CHUNK_PREFIX = "h:";
export const ENCRYPTED_CHUNK_PREFIX = "h:+";
export const OBFUSCATED_ID_PREFIX = "f:";
export const EDEN_HKDF_KEY = "h:++++++ihkdf";

export const KAGAMI_SETUP_PROTOCOL = "setupkagami";
export const LEGACY_SETUP_PROTOCOL = "setuplivesync";
export const KAGAMI_SETUP_URI_BASE = `obsidian://${KAGAMI_SETUP_PROTOCOL}?settings=`;
export const LEGACY_SETUP_URI_BASE = `obsidian://${LEGACY_SETUP_PROTOCOL}?settings=`;

export const edenEntrySchema = z.object({
  data: z.string(),
  epoch: z.number(),
});

export type EdenEntry = z.infer<typeof edenEntrySchema>;
export type EdenMap = Record<string, EdenEntry>;

const noteBaseFields = {
  _id: z.string().min(1),
  _rev: z.string().min(1).optional(),
  _deleted: z.boolean().optional(),
  _conflicts: z.array(z.string()).optional(),
  path: z.string(),
  children: z.array(z.string()),
  ctime: z.number(),
  mtime: z.number(),
  size: z.number(),
  deleted: z.boolean().optional(),
  eden: z.record(z.string(), edenEntrySchema).optional(),
};

export const plainNoteDocSchema = z.looseObject({
  ...noteBaseFields,
  type: z.literal("plain"),
});

export const binaryNoteDocSchema = z.looseObject({
  ...noteBaseFields,
  type: z.literal("newnote"),
});

export const chunkDocSchema = z.looseObject({
  _id: z.string().min(1),
  _rev: z.string().min(1).optional(),
  _deleted: z.boolean().optional(),
  type: z.literal("leaf"),
  data: z.string(),
  e_: z.boolean().optional(),
});

export const nodeDataSchema = z.looseObject({
  device_name: z.string().optional(),
  app_version: z.string().optional(),
  plugin_version: z.string().optional(),
  progress: z.string().optional(),
  last_seen: z.number().optional(),
});

export const milestoneDocSchema = z.looseObject({
  _id: z.string().min(1),
  _rev: z.string().min(1).optional(),
  type: z.literal("milestoneinfo"),
  created: z.number(),
  locked: z.boolean(),
  cleaned: z.boolean(),
  accepted_nodes: z.array(z.string()),
  node_chunk_info: z.record(z.string(), z.unknown()).optional(),
  node_info: z.record(z.string(), nodeDataSchema).optional(),
});

export const syncParamsDocSchema = z.looseObject({
  _id: z.string().min(1),
  _rev: z.string().min(1).optional(),
  type: z.literal("sync-parameters"),
  protocolVersion: z.number(),
  pbkdf2salt: z.string(),
});

export const versionDocSchema = z.looseObject({
  _id: z.string().min(1),
  _rev: z.string().min(1).optional(),
  type: z.literal("versioninfo"),
  version: z.number(),
});

export const syncInfoDocSchema = z.looseObject({
  _id: z.literal(SYNC_INFO_DOC_ID),
  _rev: z.string().min(1).optional(),
  type: z.literal("syncinfo"),
  data: z.string(),
  e_: z.boolean().optional(),
});

export const couchDocSchema = z.discriminatedUnion("type", [
  plainNoteDocSchema,
  binaryNoteDocSchema,
  chunkDocSchema,
  milestoneDocSchema,
  syncParamsDocSchema,
  versionDocSchema,
  syncInfoDocSchema,
]);

export type PlainNoteDoc = z.infer<typeof plainNoteDocSchema>;
export type BinaryNoteDoc = z.infer<typeof binaryNoteDocSchema>;
export type NoteDoc = PlainNoteDoc | BinaryNoteDoc;
export type ChunkDoc = z.infer<typeof chunkDocSchema>;
export type MilestoneDoc = z.infer<typeof milestoneDocSchema>;
export type SyncParamsDoc = z.infer<typeof syncParamsDocSchema>;
export type VersionDoc = z.infer<typeof versionDocSchema>;
export type SyncInfoDoc = z.infer<typeof syncInfoDocSchema>;
export type CouchDoc = z.infer<typeof couchDocSchema>;

export function isNoteDoc(doc: CouchDoc): doc is NoteDoc {
  return doc.type === "plain" || doc.type === "newnote";
}

export type SyncErrorKind = "network" | "auth" | "crypto" | "locked" | "protocol" | "storage";

export interface SyncError {
  readonly kind: SyncErrorKind;
  readonly message: string;
  readonly cause?: unknown;
}

export type SyncState =
  | { readonly status: "unconfigured" }
  | { readonly status: "idle"; readonly lastSyncedAt?: number }
  | { readonly status: "syncing"; readonly sent: number; readonly received: number }
  | { readonly status: "live"; readonly sent: number; readonly received: number }
  | { readonly status: "paused"; readonly reason: "suspended" | "background" | "offline" | "sync-guard" | "locked" }
  | { readonly status: "error"; readonly error: SyncError };

export type ReplicationOutcome =
  | { readonly status: "completed"; readonly sent: number; readonly received: number }
  | { readonly status: "cancelled" }
  | { readonly status: "locked" }
  | { readonly status: "failed"; readonly error: SyncError };

export type VaultEvent =
  | { readonly kind: "upsert"; readonly path: string }
  | { readonly kind: "delete"; readonly path: string }
  | { readonly kind: "rename"; readonly oldPath: string; readonly newPath: string };

export type ConflictChoice =
  | { readonly kind: "keep-local" }
  | { readonly kind: "keep-remote" }
  | { readonly kind: "use-merged"; readonly content: string }
  | { readonly kind: "keep-both"; readonly content: string }
  | { readonly kind: "cancel" };

export type LogLevel = "debug" | "info" | "notice" | "error";

export interface LogEntry {
  readonly timestamp: number;
  readonly level: LogLevel;
  readonly message: string;
}
