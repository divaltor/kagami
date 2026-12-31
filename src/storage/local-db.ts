import type PouchDB from "pouchdb-core";
import { z } from "zod";
import type { EncryptionConfig } from "@/domain/settings";
import { CHUNK_PREFIX, couchDocSchema, isNoteDoc } from "@/domain/types";
import type { ChunkDoc, CouchDoc, NoteDoc } from "@/domain/types";
import { base64ToBytes, splitBinaryChunks, splitTextChunks } from "./chunker";
import { ChunkHasher } from "./hasher";
import { documentIdToPath, pathToDocumentId } from "./path-codec";

const MAX_CHUNK_CACHE = 4000;

export type LocalFileContent =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "binary"; readonly bytes: Uint8Array };

export interface LocalFilePayload {
  readonly path: string;
  readonly ctime: number;
  readonly mtime: number;
  readonly size: number;
  readonly content: LocalFileContent;
}

export interface LocalDbConfig {
  readonly encryption: EncryptionConfig;
  readonly caseSensitive: boolean;
  readonly maxPieceSize: number;
  readonly minChunkSize: number;
}

export interface PutResult {
  readonly ok: true;
  readonly id: string;
  readonly rev: string;
}

export interface MissingChunksResult {
  readonly kind: "missing-chunks";
  readonly missingIds: readonly string[];
}

export type ReadContentResult =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "binary"; readonly bytes: Uint8Array }
  | MissingChunksResult;

const statusErrorSchema = z.looseObject({ status: z.number() });
const revisionsEnvelopeSchema = z.looseObject({
  _revisions: z.object({ start: z.number(), ids: z.array(z.string()) }).optional(),
});

function expandRevisions(revs: { readonly start: number; readonly ids: readonly string[] } | undefined): string[] {
  if (revs === undefined) return [];
  const list: string[] = [];
  for (let i = 0; i < revs.ids.length; i++) {
    const id = revs.ids[i];
    if (id !== undefined) list.push(`${revs.start - i}-${id}`);
  }
  return list;
}

function hasHttpStatus(parsed: ReturnType<typeof statusErrorSchema.safeParse>, expected: number): boolean {
  return parsed.success && parsed.data.status === expected;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const merged = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return merged;
}

export class LocalDB {
  private readonly chunkCache = new Map<string, string>();
  private readonly confirmedChunks = new Set<string>();
  private readonly hasher = new ChunkHasher();

  constructor(readonly pouch: PouchDB.Database<CouchDoc>) {}

  private rememberChunk(id: string, data: string): void {
    if (this.chunkCache.size >= MAX_CHUNK_CACHE) {
      const oldest = this.chunkCache.keys().next().value;
      if (oldest !== undefined) this.chunkCache.delete(oldest);
    }
    this.chunkCache.set(id, data);
    this.confirmedChunks.add(id);
  }

  clearCaches(): void {
    this.chunkCache.clear();
    this.confirmedChunks.clear();
    this.hasher.clearCache();
  }

  async getNoteById(id: string, includeConflicts = false): Promise<NoteDoc | undefined> {
    try {
      const raw = await this.pouch.get(id, includeConflicts ? { conflicts: true } : undefined);
      const parsed = couchDocSchema.safeParse(raw);
      return parsed.success && isNoteDoc(parsed.data) ? parsed.data : undefined;
    } catch (error) {
      if (hasHttpStatus(statusErrorSchema.safeParse(error), 404)) return undefined;
      throw error;
    }
  }

  async getNoteByPath(
    vaultPath: string,
    config: LocalDbConfig,
    includeConflicts = false,
  ): Promise<NoteDoc | undefined> {
    const id = await pathToDocumentId(vaultPath, config.encryption, config.caseSensitive);
    return await this.getNoteById(id, includeConflicts);
  }

  async getRevision(id: string, rev: string): Promise<NoteDoc | undefined> {
    try {
      const raw = await this.pouch.get(id, { rev });
      const parsed = couchDocSchema.safeParse(raw);
      return parsed.success && isNoteDoc(parsed.data) ? parsed.data : undefined;
    } catch (error) {
      if (hasHttpStatus(statusErrorSchema.safeParse(error), 404)) return undefined;
      throw error;
    }
  }

  async findCommonAncestorDoc(id: string, revA: string, revB: string): Promise<NoteDoc | undefined> {
    const [rawA, rawB] = await Promise.all([
      this.pouch.get(id, { rev: revA, revs: true }).catch(() => null),
      this.pouch.get(id, { rev: revB, revs: true }).catch(() => null),
    ]);
    const parsedA = revisionsEnvelopeSchema.safeParse(rawA);
    const parsedB = revisionsEnvelopeSchema.safeParse(rawB);
    const setA = new Set(expandRevisions(parsedA.success ? parsedA.data._revisions : undefined));
    const listB = expandRevisions(parsedB.success ? parsedB.data._revisions : undefined);
    for (const candidate of listB) {
      if (candidate !== revA && candidate !== revB && setA.has(candidate)) {
        return await this.getRevision(id, candidate);
      }
    }
    return undefined;
  }

  async listNotes(includeConflicts = false): Promise<NoteDoc[]> {
    const res = await this.pouch.allDocs({ include_docs: true, conflicts: includeConflicts });
    const notes: NoteDoc[] = [];
    for (const row of res.rows) {
      if (row.id.startsWith("_") || row.id.startsWith(CHUNK_PREFIX) || row.doc === undefined) continue;
      const parsed = couchDocSchema.safeParse(row.doc);
      if (parsed.success && isNoteDoc(parsed.data)) notes.push(parsed.data);
    }
    return notes;
  }

  async listConflictedNotes(): Promise<NoteDoc[]> {
    const all = await this.listNotes(true);
    const conflicted: NoteDoc[] = [];
    for (const note of all) {
      if (note._conflicts !== undefined && note._conflicts.length > 0) conflicted.push(note);
    }
    return conflicted;
  }

  private async collectMissingChunks(pending: readonly ChunkDoc[]): Promise<ChunkDoc[]> {
    const existing = await this.pouch.allDocs({ keys: pending.map((doc) => doc._id) });
    const toWrite: ChunkDoc[] = [];
    for (let i = 0; i < pending.length; i++) {
      const doc = pending[i];
      const row = existing.rows[i];
      if (doc === undefined) continue;
      if (row !== undefined && !("error" in row) && row.value.deleted !== true) {
        this.rememberChunk(doc._id, doc.data);
      } else {
        toWrite.push(doc);
      }
    }
    return toWrite;
  }

  private async writeChunkBatch(toWrite: readonly ChunkDoc[]): Promise<void> {
    if (toWrite.length === 0) return;
    const results = await this.pouch.bulkDocs([...toWrite]);
    for (let i = 0; i < toWrite.length; i++) {
      const doc = toWrite[i];
      const res = results[i];
      if (doc === undefined || res === undefined) continue;
      if (("ok" in res && res.ok) || hasHttpStatus(statusErrorSchema.safeParse(res), 409)) {
        this.rememberChunk(doc._id, doc.data);
      } else {
        throw new Error(`Failed to store chunk ${doc._id}.`);
      }
    }
  }

  private async ensureChunksStored(pieces: readonly string[], encryption: EncryptionConfig): Promise<string[]> {
    const childIds: string[] = [];
    const pending: ChunkDoc[] = [];
    const seen = new Set<string>();
    for (const piece of pieces) {
      const chunkId = await this.hasher.hashChunkId(piece, encryption);
      childIds.push(chunkId);
      if (this.confirmedChunks.has(chunkId) || seen.has(chunkId)) continue;
      seen.add(chunkId);
      pending.push({ _id: chunkId, type: "leaf", data: piece });
    }
    if (pending.length === 0) return childIds;
    const toWrite = await this.collectMissingChunks(pending);
    await this.writeChunkBatch(toWrite);
    return childIds;
  }

  async putFile(file: LocalFilePayload, config: LocalDbConfig, baseRev?: string): Promise<PutResult> {
    const id = await pathToDocumentId(file.path, config.encryption, config.caseSensitive);
    const pieces =
      file.content.kind === "text"
        ? splitTextChunks(file.content.text, config.maxPieceSize, config.minChunkSize)
        : splitBinaryChunks(file.content.bytes, config.maxPieceSize, file.path);

    const children = await this.ensureChunksStored(pieces, config.encryption);
    const existing = baseRev === undefined ? await this.getNoteById(id) : undefined;
    const rev = baseRev ?? existing?._rev;

    const baseDoc = {
      _id: id,
      path: file.path,
      children,
      ctime: Math.floor(file.ctime),
      mtime: Math.floor(file.mtime),
      size: file.size,
      type: file.content.kind === "text" ? ("plain" as const) : ("newnote" as const),
    };
    const docToSave: NoteDoc = rev === undefined ? baseDoc : { ...baseDoc, _rev: rev };
    const response = await this.pouch.put(docToSave);
    return { ok: true, id: response.id, rev: response.rev };
  }

  async markDeleted(vaultPath: string, config: LocalDbConfig): Promise<boolean> {
    const existing = await this.getNoteByPath(vaultPath, config);
    if (existing === undefined || existing._rev === undefined || existing.deleted === true) return false;
    await this.pouch.put({
      ...existing,
      _rev: existing._rev,
      children: [],
      deleted: true,
      mtime: Date.now(),
      size: 0,
    });
    return true;
  }

  private collectCachedChunks(doc: NoteDoc) {
    const resolved = new Map<string, string>();
    const uncached: string[] = [];
    for (const chunkId of doc.children) {
      const cached = this.chunkCache.get(chunkId) ?? doc.eden?.[chunkId]?.data;
      if (cached === undefined) uncached.push(chunkId);
      else resolved.set(chunkId, cached);
    }
    return { resolved, uncached };
  }

  private async loadNoteChunkMap(doc: NoteDoc): Promise<Map<string, string>> {
    const { resolved, uncached } = this.collectCachedChunks(doc);
    if (uncached.length === 0) return resolved;
    const fetched = await this.pouch.allDocs({ keys: uncached, include_docs: true });
    for (const row of fetched.rows) {
      if ("error" in row || row.doc === undefined) continue;
      const parsed = couchDocSchema.safeParse(row.doc);
      if (parsed.success && parsed.data.type === "leaf") {
        resolved.set(parsed.data._id, parsed.data.data);
        this.rememberChunk(parsed.data._id, parsed.data.data);
      }
    }
    return resolved;
  }

  private assemblePieces(doc: NoteDoc, chunks: ReadonlyMap<string, string>) {
    const pieces: string[] = [];
    const missing: string[] = [];
    for (const chunkId of doc.children) {
      const data = chunks.get(chunkId);
      if (data === undefined) missing.push(chunkId);
      else pieces.push(data);
    }
    return { pieces, missing };
  }

  async readNoteContent(doc: NoteDoc): Promise<ReadContentResult> {
    if (doc.deleted === true || doc.children.length === 0) {
      return doc.type === "plain" ? { kind: "text", text: "" } : { kind: "binary", bytes: new Uint8Array(0) };
    }
    const chunks = await this.loadNoteChunkMap(doc);
    const { pieces, missing } = this.assemblePieces(doc, chunks);
    if (missing.length > 0) return { kind: "missing-chunks", missingIds: missing };
    if (doc.type === "plain") return { kind: "text", text: pieces.join("") };
    return { kind: "binary", bytes: concatBytes(pieces.map((part) => base64ToBytes(part))) };
  }

  async resolveConflict(
    docId: string,
    winningRev: string,
    revsToDelete: readonly string[],
    updatedContent?: { readonly payload: LocalFilePayload; readonly config: LocalDbConfig },
  ): Promise<void> {
    if (updatedContent !== undefined) {
      await this.putFile(updatedContent.payload, updatedContent.config, winningRev);
    }
    for (const rev of revsToDelete) {
      try {
        await this.pouch.remove(docId, rev);
      } catch (error) {
        if (!hasHttpStatus(statusErrorSchema.safeParse(error), 404)) throw error;
      }
    }
  }

  getPathForDoc(doc: NoteDoc): string {
    return documentIdToPath(doc._id, doc.path);
  }

  async close(): Promise<void> {
    this.clearCaches();
    await this.pouch.close();
  }

  async destroy(): Promise<void> {
    this.clearCaches();
    await this.pouch.destroy();
  }
}
