import type { CouchDoc } from "@/domain/couch-doc";
import type { Settings } from "@/domain/settings";
import type { LocalDb } from "@/storage/local-db";
import { PathCodec } from "@/storage/path-codec";
import type { SyncGuard } from "@/vault/sync-guard";
import type { Vault } from "@/vault/vault";
import { Conflicts } from "@/sync/conflicts";
import type { Log } from "@/sync/log";

export * as Reflector from "@/sync/reflector";

const MTIME_TOLERANCE_MS = 2000;

export interface ScanResult {
  readonly uploaded: number;
  readonly reflected: number;
}

export interface Deps {
  readonly db: LocalDb.Store;
  readonly vault: Vault.Adapter;
  readonly logs: Log.Store;
  readonly guard: SyncGuard.Guard;
  readonly promptConflict: Conflicts.Prompt;
}

type NoteState =
  | { readonly status: "reflecting"; readonly rerun: Settings.ConflictPolicy | null }
  | { readonly status: "awaiting-chunks"; readonly missing: Set<string> };

type Outcome =
  | { readonly status: "done" }
  | { readonly status: "stale" }
  | { readonly status: "cancelled" }
  | { readonly status: "missing-chunks"; readonly missingIds: readonly string[] };

const MISSING_CHUNKS = "missing-chunks";
const REFLECTING = "reflecting";
const DONE: Outcome = { status: "done" };
const STALE: Outcome = { status: "stale" };

export class Mirror {
  private readonly conflicts: Conflicts.Resolver;
  private readonly notes = new Map<string, NoteState>();
  private epoch = 0;

  constructor(private readonly deps: Deps) {
    this.conflicts = new Conflicts.Resolver(deps.db, deps.promptConflict);
  }

  clear(): void {
    this.epoch++;
    this.notes.clear();
  }

  async reflectPulled(note: CouchDoc.Note, policy: Settings.ConflictPolicy): Promise<void> {
    try {
      await this.reflect(note, policy);
    } catch (error) {
      this.deps.logs.add("error", `Failed reflecting ${note._id}: ${String(error)}`);
    }
  }

  retryReady(chunkIds: readonly string[], policy: Settings.ConflictPolicy): void {
    for (const [noteId, state] of this.notes) {
      if (state.status === REFLECTING) {
        this.notes.set(noteId, { status: REFLECTING, rerun: policy });
        continue;
      }
      for (const chunkId of chunkIds) state.missing.delete(chunkId);
      if (state.missing.size === 0) {
        this.notes.delete(noteId);
        void this.reflectById(noteId, policy);
      }
    }
  }

  async scan(policy: Settings.ConflictPolicy): Promise<ScanResult> {
    const localMtimes = new Map<string, number>();
    let uploaded = 0;
    for (const stat of this.deps.vault.listFiles()) {
      if (await this.deps.vault.isIgnored(stat.path, stat.size)) continue;
      localMtimes.set(stat.path, stat.mtime);
      if (await this.storeIfNewer(stat)) uploaded++;
    }
    let reflected = 0;
    for (const note of await this.deps.db.listNotes()) {
      const path = PathCodec.fromNote(note);
      if (note.deleted === true || (await this.deps.vault.isIgnored(path, note.size))) continue;
      const localMtime = localMtimes.get(path);
      if (localMtime === undefined || note.mtime > localMtime + MTIME_TOLERANCE_MS) {
        await this.reflect(note, policy);
        reflected++;
      }
    }
    this.deps.logs.add("info", `Vault scan complete: ${uploaded} stored, ${reflected} reflected.`);
    return { uploaded, reflected };
  }

  private async reflectById(noteId: string, policy: Settings.ConflictPolicy): Promise<void> {
    try {
      const note = await this.deps.db.getNote(noteId);
      if (note !== null) await this.reflect(note, policy);
    } catch (error) {
      this.deps.logs.add("error", `Failed reflecting ${noteId}: ${String(error)}`);
    }
  }

  private async reflect(note: CouchDoc.Note, policy: Settings.ConflictPolicy): Promise<void> {
    const noteId = note._id;
    if (this.notes.get(noteId)?.status === REFLECTING) {
      this.notes.set(noteId, { status: REFLECTING, rerun: policy });
      return;
    }
    const epoch = this.epoch;
    this.notes.set(noteId, { status: REFLECTING, rerun: null });
    let next: NoteState | null = null;
    try {
      next = await this.settle(note, policy, epoch);
    } finally {
      if (epoch === this.epoch) {
        if (next === null) this.notes.delete(noteId);
        else this.notes.set(noteId, next);
      }
    }
  }

  private async settle(
    first: CouchDoc.Note,
    policy: Settings.ConflictPolicy,
    epoch: number,
  ): Promise<NoteState | null> {
    let note: CouchDoc.Note | null = first;
    let current = policy;
    while (note !== null) {
      const outcome = await this.reflectNote(note, current, epoch);
      if (outcome.status === "stale" || outcome.status === "cancelled") return null;
      const rerun = this.pendingRerun(note._id);
      if (rerun === null) {
        return outcome.status === MISSING_CHUNKS
          ? { status: "awaiting-chunks", missing: new Set(outcome.missingIds) }
          : null;
      }
      this.notes.set(note._id, { status: REFLECTING, rerun: null });
      current = rerun;
      note = await this.deps.db.getNote(note._id);
      if (epoch !== this.epoch) return null;
    }
    return null;
  }

  private pendingRerun(noteId: string): Settings.ConflictPolicy | null {
    const state = this.notes.get(noteId);
    return state?.status === REFLECTING ? state.rerun : null;
  }

  private async reflectNote(note: CouchDoc.Note, policy: Settings.ConflictPolicy, epoch: number): Promise<Outcome> {
    const resolution = await this.conflicts.resolve(note._id, policy);
    if (epoch !== this.epoch) return STALE;
    switch (resolution.status) {
      case MISSING_CHUNKS:
      case "cancelled":
        return resolution;
      case "none":
      case "resolved":
        return await this.write(note, epoch);
    }
  }

  private async write(note: CouchDoc.Note, epoch: number): Promise<Outcome> {
    const latest = (await this.deps.db.getNote(note._id)) ?? note;
    const vaultPath = PathCodec.fromNote(latest);
    const ignored = await this.deps.vault.isIgnored(vaultPath, latest.size);
    if (epoch !== this.epoch) return STALE;
    if (ignored) return DONE;
    if (latest.deleted === true) {
      if (!this.deps.guard.recordDeletion(vaultPath)) return DONE;
      await this.deps.vault.deleteFile(vaultPath);
      this.deps.logs.add("debug", `Reflected deletion: ${vaultPath}`);
      return DONE;
    }
    const content = await this.deps.db.readContent(latest);
    if (epoch !== this.epoch) return STALE;
    if (content.kind === MISSING_CHUNKS) {
      this.deps.logs.add("info", `Skipped ${vaultPath}: missing ${content.missingIds.length} chunk(s).`);
      return { status: MISSING_CHUNKS, missingIds: content.missingIds };
    }
    await this.deps.vault.writeFile(vaultPath, content, latest.mtime, latest.ctime);
    this.deps.logs.add("debug", `Reflected remote file: ${vaultPath}`);
    return DONE;
  }

  private async storeIfNewer(stat: Vault.FileStat): Promise<boolean> {
    const stored = await this.deps.db.findNote(stat.path);
    if (stored !== null && stored.deleted !== true && stat.mtime <= stored.mtime + MTIME_TOLERANCE_MS) return false;
    const file = await this.deps.vault.readFile(stat.path);
    if (file === null) return false;
    await this.deps.db.putFile(file);
    return true;
  }
}
