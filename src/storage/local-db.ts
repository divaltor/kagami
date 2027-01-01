import { concatBytes } from "@noble/ciphers/utils.js";
import { z } from "zod";
import { Bytes } from "@/domain/bytes";
import { CouchDoc } from "@/domain/couch-doc";
import { Settings } from "@/domain/settings";
import { ChunkId } from "@/storage/chunk-id";
import { Chunker } from "@/storage/chunker";
import { PathCodec } from "@/storage/path-codec";
import { Pouch } from "@/storage/pouchdb";

export * as LocalDb from "@/storage/local-db";

const MAX_CHUNK_CACHE = 4000;

export type Content =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "binary"; readonly bytes: Uint8Array };

export type ReadResult = Content | { readonly kind: "missing-chunks"; readonly missingIds: readonly string[] };

export interface File {
  readonly path: string;
  readonly ctime: number;
  readonly mtime: number;
  readonly size: number;
  readonly content: Content;
}

export interface Config {
  readonly encryption: Settings.Encryption;
  readonly caseSensitive: boolean;
  readonly maxPieceSize: number;
  readonly minChunkSize: number;
}

export function config(settings: Settings.Info): Config {
  return {
    encryption: Settings.encryption(settings),
    caseSensitive: settings.handleFilenameCaseSensitive,
    maxPieceSize: Chunker.maxPieceSize(settings.customChunkSize),
    minChunkSize: settings.minimumChunkSize,
  };
}

type Lifecycle =
  | { readonly status: "open"; readonly epoch: number; readonly db: Pouch.Database }
  | { readonly status: "closed" };

const Revisions = z.looseObject({
  _revisions: z.object({ start: z.number(), ids: z.array(z.string()) }),
});

export class Store {
  private lifecycle: Lifecycle;
  private epochs = 0;
  private settings: Config;
  private chunkIds: Promise<ChunkId.Generator>;
  private readonly chunkCache = new Map<string, string>();
  private readonly confirmedChunks = new Set<string>();

  constructor(
    private readonly openPouch: () => Pouch.Database,
    initial: Config,
  ) {
    this.lifecycle = { status: "open", epoch: this.nextEpoch(), db: openPouch() };
    this.settings = initial;
    this.chunkIds = ChunkId.generator(initial.encryption);
  }

  get pouch(): Pouch.Database {
    return this.openDb().db;
  }

  configure(next: Config): void {
    this.settings = next;
    this.chunkIds = ChunkId.generator(next.encryption);
    this.clearCaches();
    if (this.lifecycle.status === "open") {
      this.lifecycle = { status: "open", epoch: this.nextEpoch(), db: this.lifecycle.db };
    }
  }

  async getNote(id: string, options: PouchDB.Core.GetOptions = {}): Promise<CouchDoc.Note | null> {
    return await Pouch.getOrNull(this.pouch, id, CouchDoc.NoteOrNull, options);
  }

  async findNote(vaultPath: string): Promise<CouchDoc.Note | null> {
    return await this.getNote(await this.documentId(vaultPath));
  }

  async listNotes(): Promise<CouchDoc.Note[]> {
    const res = await this.pouch.allDocs({ include_docs: true, conflicts: true });
    return res.rows
      .filter((row) => !row.id.startsWith("_") && !row.id.startsWith(CouchDoc.CHUNK_PREFIX))
      .map((row) => CouchDoc.NoteOrNull.parse(row.doc))
      .filter((note) => note !== null);
  }

  async commonAncestor(id: string, revA: string, revB: string): Promise<CouchDoc.Note | null> {
    const [historyA, historyB] = await Promise.all([this.history(id, revA), this.history(id, revB)]);
    const ancestor = historyB.find((rev) => rev !== revA && rev !== revB && historyA.includes(rev));
    return ancestor === undefined ? null : await this.getNote(id, { rev: ancestor });
  }

  async putFile(file: File, baseRev: string | null = null): Promise<{ readonly id: string; readonly rev: string }> {
    const id = await this.documentId(file.path);
    const pieces =
      file.content.kind === "text"
        ? Chunker.splitText(file.content.text, this.settings.maxPieceSize, this.settings.minChunkSize)
        : Chunker.splitBinary(file.content.bytes, this.settings.maxPieceSize, file.path);
    const children = await this.storeChunks(pieces);
    const existing = baseRev === null ? await this.getNote(id) : null;
    const rev = baseRev ?? existing?._rev;
    const doc: CouchDoc.Note = {
      _id: id,
      path: file.path,
      children,
      ctime: Math.floor(file.ctime),
      mtime: Math.floor(file.mtime),
      size: file.size,
      type: file.content.kind === "text" ? "plain" : "newnote",
    };
    const response = await this.pouch.put(rev === undefined ? doc : { ...doc, _rev: rev });
    return { id: response.id, rev: response.rev };
  }

  async markDeleted(vaultPath: string): Promise<boolean> {
    const existing = await this.findNote(vaultPath);
    if (existing?._rev === undefined || existing.deleted === true) return false;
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

  async readContent(note: CouchDoc.Note): Promise<ReadResult> {
    if (note.deleted === true || note.children.length === 0) {
      return note.type === "plain" ? { kind: "text", text: "" } : { kind: "binary", bytes: new Uint8Array(0) };
    }
    const chunks = await this.loadChunks(note);
    const missingIds = note.children.filter((chunkId) => !chunks.has(chunkId));
    if (missingIds.length > 0) return { kind: "missing-chunks", missingIds };
    const pieces = note.children.map((chunkId) => chunks.get(chunkId) ?? "");
    if (note.type === "plain") return { kind: "text", text: pieces.join("") };
    return { kind: "binary", bytes: concatBytes(...pieces.map((piece) => Bytes.fromBase64(piece))) };
  }

  async resolveConflict(
    id: string,
    winningRev: string,
    losingRevs: readonly string[],
    replacement: File | null,
  ): Promise<void> {
    if (replacement !== null) await this.putFile(replacement, winningRev);
    for (const rev of losingRevs) {
      try {
        await this.pouch.remove(id, rev);
      } catch (error) {
        if (Pouch.Status.parse(error).status !== Pouch.NOT_FOUND) throw error;
      }
    }
  }

  async reset(): Promise<void> {
    const previous = this.shutDown();
    const token = this.epochs;
    if (previous !== null) await previous.destroy();
    if (this.epochs !== token) return;
    this.lifecycle = { status: "open", epoch: this.nextEpoch(), db: this.openPouch() };
  }

  async close(): Promise<void> {
    await this.shutDown()?.close();
  }

  async destroy(): Promise<void> {
    await this.shutDown()?.destroy();
  }

  private openDb(): { readonly epoch: number; readonly db: Pouch.Database } {
    if (this.lifecycle.status === "closed") throw new Error("Local database is closed.");
    return this.lifecycle;
  }

  private shutDown(): Pouch.Database | null {
    const previous = this.lifecycle.status === "open" ? this.lifecycle.db : null;
    this.clearCaches();
    this.nextEpoch();
    this.lifecycle = { status: "closed" };
    return previous;
  }

  private nextEpoch(): number {
    this.epochs += 1;
    return this.epochs;
  }

  private async documentId(vaultPath: string): Promise<string> {
    return await PathCodec.toDocumentId(vaultPath, this.settings.encryption, this.settings.caseSensitive);
  }

  private async history(id: string, rev: string): Promise<string[]> {
    const parsed = Revisions.safeParse(await this.pouch.get(id, { rev, revs: true }).catch(() => null));
    if (!parsed.success) return [];
    const revisions = parsed.data._revisions;
    return revisions.ids.map((hash, index) => `${revisions.start - index}-${hash}`);
  }

  private async storeChunks(pieces: readonly string[]): Promise<string[]> {
    const open = this.openDb();
    const generate = await this.chunkIds;
    const childIds: string[] = [];
    const pending = new Map<string, CouchDoc.Chunk>();
    for (const piece of pieces) {
      const chunkId = await generate(piece);
      childIds.push(chunkId);
      if (!this.confirmedChunks.has(chunkId)) pending.set(chunkId, { _id: chunkId, type: "leaf", data: piece });
    }
    if (pending.size > 0) await this.writeMissingChunks(open, [...pending.values()]);
    return childIds;
  }

  private async writeMissingChunks(
    open: { readonly epoch: number; readonly db: Pouch.Database },
    pending: readonly CouchDoc.Chunk[],
  ): Promise<void> {
    const existing = await open.db.allDocs({ keys: pending.map((doc) => doc._id) });
    const stored = new Set(
      existing.rows.flatMap((row) => ("error" in row || row.value.deleted === true ? [] : [row.key])),
    );
    const toWrite = pending.filter((doc) => !stored.has(doc._id));
    const results = toWrite.length === 0 ? [] : await open.db.bulkDocs(toWrite);
    const failed = toWrite.find((_doc, index) => {
      const res = results[index];
      return res === undefined || !("ok" in res || Pouch.Status.parse(res).status === Pouch.CONFLICT);
    });
    if (failed !== undefined) throw new Error(`Failed to store chunk ${failed._id}.`);
    for (const doc of pending) this.rememberChunk(open.epoch, doc._id, doc.data);
  }

  private async loadChunks(note: CouchDoc.Note): Promise<Map<string, string>> {
    const { epoch, db } = this.openDb();
    const resolved = new Map<string, string>();
    for (const chunkId of note.children) {
      const cached = this.chunkCache.get(chunkId) ?? note.eden?.[chunkId]?.data;
      if (cached !== undefined) resolved.set(chunkId, cached);
    }
    const uncached = note.children.filter((chunkId) => !resolved.has(chunkId));
    if (uncached.length === 0) return resolved;
    const fetched = await db.allDocs({ keys: uncached, include_docs: true });
    for (const row of fetched.rows) {
      const parsed = CouchDoc.Chunk.safeParse("error" in row ? null : row.doc);
      if (!parsed.success) continue;
      resolved.set(parsed.data._id, parsed.data.data);
      this.rememberChunk(epoch, parsed.data._id, parsed.data.data);
    }
    return resolved;
  }

  private rememberChunk(epoch: number, id: string, data: string): void {
    if (this.lifecycle.status !== "open" || this.lifecycle.epoch !== epoch) return;
    if (this.chunkCache.size >= MAX_CHUNK_CACHE) {
      const oldest = this.chunkCache.keys().next();
      if (oldest.done !== true) this.chunkCache.delete(oldest.value);
    }
    this.chunkCache.set(id, data);
    this.confirmedChunks.add(id);
  }

  private clearCaches(): void {
    this.chunkCache.clear();
    this.confirmedChunks.clear();
  }
}
