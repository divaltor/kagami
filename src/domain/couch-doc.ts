import { z } from "zod";

export * as CouchDoc from "@/domain/couch-doc";

export const MILESTONE_ID = "obsydian_livesync_milestone";
export const SYNC_PARAMS_ID = "_local/obsidian_livesync_sync_parameters";
export const LEGACY_SYNC_PARAMS_ID = "sync-parameters";
export const SYNC_INFO_ID = "syncinfo";

export const CHUNK_PREFIX = "h:";
export const ENCRYPTED_CHUNK_PREFIX = "h:+";
export const OBFUSCATED_ID_PREFIX = "f:";
export const EDEN_HKDF_KEY = "h:++++++ihkdf";

export const EdenEntry = z.object({ data: z.string(), epoch: z.number() });
export type EdenEntry = z.infer<typeof EdenEntry>;

export const Eden = z.record(z.string(), EdenEntry);
export type Eden = z.infer<typeof Eden>;

const noteFields = {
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
  eden: Eden.optional(),
};

export const PlainNote = z.looseObject({ ...noteFields, type: z.literal("plain") });
export type PlainNote = z.infer<typeof PlainNote>;

export const BinaryNote = z.looseObject({ ...noteFields, type: z.literal("newnote") });
export type BinaryNote = z.infer<typeof BinaryNote>;

export const Note = z.discriminatedUnion("type", [PlainNote, BinaryNote]);
export type Note = z.infer<typeof Note>;

export const NoteOrNull = Note.nullable().catch(null);

export const Chunk = z.looseObject({
  _id: z.string().min(1),
  _rev: z.string().min(1).optional(),
  _deleted: z.boolean().optional(),
  type: z.literal("leaf"),
  data: z.string(),
  e_: z.boolean().optional(),
});
export type Chunk = z.infer<typeof Chunk>;

export const Milestone = z.looseObject({
  _id: z.string().min(1),
  _rev: z.string().min(1).optional(),
  type: z.literal("milestoneinfo"),
  created: z.number(),
  locked: z.boolean(),
  cleaned: z.boolean(),
  accepted_nodes: z.array(z.string()),
  node_chunk_info: z.record(z.string(), z.unknown()).optional(),
  node_info: z
    .record(
      z.string(),
      z.looseObject({
        device_name: z.string().optional(),
        app_version: z.string().optional(),
        plugin_version: z.string().optional(),
        progress: z.string().optional(),
        last_seen: z.number().optional(),
      }),
    )
    .optional(),
});
export type Milestone = z.infer<typeof Milestone>;

export const SyncParams = z.looseObject({
  _id: z.string().min(1),
  _rev: z.string().min(1).optional(),
  type: z.literal("sync-parameters"),
  protocolVersion: z.number().optional(),
  pbkdf2salt: z.string().min(1),
});
export type SyncParams = z.infer<typeof SyncParams>;

const Version = z.looseObject({
  _id: z.string().min(1),
  _rev: z.string().min(1).optional(),
  type: z.literal("versioninfo"),
  version: z.number(),
});

export const SyncInfo = z.looseObject({
  _id: z.literal(SYNC_INFO_ID),
  _rev: z.string().min(1).optional(),
  type: z.literal("syncinfo"),
  data: z.string(),
  e_: z.boolean().optional(),
});
export type SyncInfo = z.infer<typeof SyncInfo>;

export const Any = z.discriminatedUnion("type", [
  PlainNote,
  BinaryNote,
  Chunk,
  Milestone,
  SyncParams,
  Version,
  SyncInfo,
]);
export type Any = z.infer<typeof Any>;

export function isNote(doc: Any): doc is Note {
  return doc.type === "plain" || doc.type === "newnote";
}
