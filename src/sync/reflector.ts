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

export class Mirror {
  private readonly conflicts: Conflicts.Resolver;
  private readonly missingChunks = new Map<string, Set<string>>();

  constructor(private readonly deps: Deps) {
    this.conflicts = new Conflicts.Resolver(deps.db, deps.promptConflict);
  }

  clear(): void {
    this.missingChunks.clear();
  }

  async reflectPulled(note: CouchDoc.Note, policy: Settings.ConflictPolicy): Promise<void> {
    try {
      await this.reflectNote(note, policy);
    } catch (error) {
      this.deps.logs.add("error", `Failed reflecting ${note._id}: ${String(error)}`);
    }
  }

  retryReady(chunkIds: readonly string[], policy: Settings.ConflictPolicy): void {
    if (this.missingChunks.size === 0) return;
    for (const [noteId, pending] of this.missingChunks) {
      for (const chunkId of chunkIds) pending.delete(chunkId);
      if (pending.size === 0) {
        this.missingChunks.delete(noteId);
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
        await this.reflectNote(note, policy);
        reflected++;
      }
    }
    this.deps.logs.add("info", `Vault scan complete: ${uploaded} stored, ${reflected} reflected.`);
    return { uploaded, reflected };
  }

  private async reflectById(noteId: string, policy: Settings.ConflictPolicy): Promise<void> {
    const note = await this.deps.db.getNote(noteId);
    if (note !== null) await this.reflectPulled(note, policy);
  }

  private async reflectNote(note: CouchDoc.Note, policy: Settings.ConflictPolicy): Promise<void> {
    const resolution = await this.conflicts.resolve(note._id, policy);
    if (resolution.status === "postponed") {
      if (resolution.missingIds.length > 0) this.missingChunks.set(note._id, new Set(resolution.missingIds));
      return;
    }
    const latest = (await this.deps.db.getNote(note._id)) ?? note;
    const vaultPath = PathCodec.fromNote(latest);
    if (await this.deps.vault.isIgnored(vaultPath, latest.size)) {
      this.missingChunks.delete(latest._id);
      return;
    }
    if (latest.deleted === true) {
      this.missingChunks.delete(latest._id);
      if (!this.deps.guard.recordDeletion(vaultPath)) return;
      await this.deps.vault.deleteFile(vaultPath);
      this.deps.logs.add("debug", `Reflected deletion: ${vaultPath}`);
      return;
    }
    const content = await this.deps.db.readContent(latest);
    if (content.kind === "missing-chunks") {
      this.missingChunks.set(latest._id, new Set(content.missingIds));
      this.deps.logs.add("info", `Skipped ${vaultPath}: missing ${content.missingIds.length} chunk(s).`);
      return;
    }
    this.missingChunks.delete(latest._id);
    await this.deps.vault.writeFile(vaultPath, content, latest.mtime, latest.ctime);
    this.deps.logs.add("debug", `Reflected remote file: ${vaultPath}`);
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
