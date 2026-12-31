import type { Http } from "@/couchdb/http";
import { CouchRemote } from "@/couchdb/remote";
import { Replication } from "@/couchdb/replication";
import type { CouchDoc } from "@/domain/couch-doc";
import { Settings } from "@/domain/settings";
import { LocalDb } from "@/storage/local-db";
import { PathCodec } from "@/storage/path-codec";
import type { Pouch } from "@/storage/pouchdb";
import { EventQueue } from "@/vault/event-queue";
import { SyncGuard } from "@/vault/sync-guard";
import type { Vault } from "@/vault/vault";
import { Conflicts } from "@/sync/conflicts";
import type { Log } from "@/sync/log";

export * as Sync from "@/sync/sync";

const MTIME_TOLERANCE_MS = 2000;

export type State =
  | { readonly status: "unconfigured" }
  | { readonly status: "idle" }
  | { readonly status: "syncing"; readonly sent: number; readonly received: number }
  | { readonly status: "live"; readonly sent: number; readonly received: number }
  | { readonly status: "paused"; readonly reason: "suspended" | "background" | "sync-guard" | "locked" }
  | { readonly status: "error"; readonly error: Replication.Failure };

export interface ScanResult {
  readonly uploaded: number;
  readonly reflected: number;
}

export interface Host {
  readonly db: LocalDb.Store;
  readonly vault: Vault.Adapter;
  readonly logs: Log.Store;
  readonly deviceId: string;
  readonly transport: Http.Transport;
  readonly promptConflict: Conflicts.Prompt;
  readonly onSyncGuardTripped: (deletedPaths: readonly string[]) => void;
  readonly onStateChange: (state: State) => void;
  readonly onNotice: (message: string) => void;
  readonly scheduleTimeout: EventQueue.Schedule;
  readonly scheduleInterval: EventQueue.Schedule;
}

export class Engine {
  private readonly replication = new Replication.Runner();
  private readonly conflicts: Conflicts.Resolver;
  private readonly queue: EventQueue.Queue;
  private readonly guard: SyncGuard.Guard;
  private settings: Settings.Info;
  private server: CouchRemote.Server;
  private current: State = { status: "unconfigured" };
  private cancelPeriodic: EventQueue.Cancel | null = null;
  private activeScan: Promise<ScanResult> | null = null;

  constructor(
    private readonly host: Host,
    settings: Settings.Info,
  ) {
    this.settings = settings;
    this.server = new CouchRemote.Server(settings, host.transport);
    this.conflicts = new Conflicts.Resolver(host.db, host.promptConflict);
    this.guard = new SyncGuard.Guard(guardConfig(settings), (paths) => {
      this.setState({ status: "paused", reason: "sync-guard" });
      void this.replication.stop();
      host.onSyncGuardTripped(paths);
    });
    this.queue = new EventQueue.Queue(async (event) => {
      await this.handleVaultEvent(event);
    }, host.scheduleTimeout);
    this.configure(settings);
  }

  get state(): State {
    return this.current;
  }

  configure(next: Settings.Info): void {
    this.settings = next;
    this.server = new CouchRemote.Server(next, this.host.transport);
    this.host.db.configure(LocalDb.config(next));
    this.host.logs.setVerbose(next.showVerboseLog);
    this.guard.configure(guardConfig(next));
  }

  async applySettings(next: Settings.Info): Promise<void> {
    this.configure(next);
    this.stopPeriodic();
    await this.replication.stop();
    if (!Settings.isConnected(next)) {
      this.setState({ status: "unconfigured" });
      return;
    }
    if (next.suspended) {
      this.setState({ status: "paused", reason: "suspended" });
      return;
    }
    const mode = Settings.syncMode(next);
    switch (mode.kind) {
      case "live":
        await this.startLive();
        return;
      case "periodic":
        this.setState({ status: "idle" });
        this.cancelPeriodic = this.host.scheduleInterval(() => {
          void this.syncNow();
        }, mode.intervalMs);
        return;
      case "on-events":
      case "manual":
        this.setState({ status: "idle" });
    }
  }

  async resumeAfterSyncGuard(): Promise<void> {
    this.guard.bypass();
    await this.applySettings(this.settings);
  }

  enqueueVaultEvent(event: EventQueue.Event): void {
    if (!Settings.isConnected(this.settings) || this.settings.suspended) return;
    this.queue.enqueue(event);
  }

  async flushPendingVaultEvents(): Promise<void> {
    await this.queue.flush();
  }

  async scanVault(): Promise<ScanResult> {
    this.activeScan ??= this.runVaultScan().finally(() => {
      this.activeScan = null;
    });
    return await this.activeScan;
  }

  async syncNow(): Promise<Replication.Outcome> {
    if (!Settings.isConnected(this.settings)) {
      return { status: "failed", error: { kind: "protocol", message: "CouchDB is not configured.", cause: null } };
    }
    await this.activeScan;
    await this.queue.flush();
    return await this.replicate("sync");
  }

  async rebuild(direction: "pull" | "push"): Promise<Replication.Outcome> {
    await this.replication.stop();
    if (direction === "push") await this.server.recreate();
    await this.host.db.reset();
    if (direction === "push") await this.scanVault();
    const outcome = await this.replicate(direction);
    if (direction === "pull" && outcome.status === "completed") await this.scanVault();
    return outcome;
  }

  async setServerLock(locked: boolean): Promise<void> {
    await this.withRemote(async (pouch) => {
      await CouchRemote.setLock(pouch, locked, this.host.deviceId);
    });
  }

  async reclaimServerSpace(): Promise<void> {
    const deleted = await this.withRemote(async (pouch) => await CouchRemote.reclaimChunks(pouch));
    this.host.onNotice(`Reclaimed ${deleted} unreachable chunk(s) and compacted remote database.`);
  }

  async pauseForBackground(): Promise<void> {
    if (this.settings.keepReplicationActiveInBackground) return;
    this.stopPeriodic();
    await this.replication.stop();
    if (this.current.status === "live" || this.current.status === "syncing") {
      this.setState({ status: "paused", reason: "background" });
    }
  }

  async resumeFromBackground(): Promise<void> {
    if (this.current.status === "paused" && this.current.reason === "background") {
      await this.applySettings(this.settings);
    }
  }

  async abortActiveSync(): Promise<void> {
    await this.replication.stop();
    this.setState({ status: "idle" });
  }

  async dispose(): Promise<void> {
    this.stopPeriodic();
    this.queue.stop();
    await this.replication.stop();
  }

  private setState(next: State): void {
    this.current = next;
    this.host.onStateChange(next);
  }

  private stopPeriodic(): void {
    this.cancelPeriodic?.();
    this.cancelPeriodic = null;
  }

  private async startLive(): Promise<void> {
    this.setState({ status: "live", sent: 0, received: 0 });
    const outcome = await this.replication.run("live", this.host.db.pouch, this.server, this.host.deviceId, {
      ...this.callbacks(),
      onProgress: (sent, received) => {
        this.setState({ status: "live", sent, received });
      },
    });
    if (outcome.status === "locked") {
      this.setState({ status: "paused", reason: "locked" });
      this.host.onNotice("Remote server is locked. Unlock or mark this device resolved in settings.");
    }
    if (outcome.status === "failed") this.setState({ status: "error", error: outcome.error });
  }

  private async replicate(mode: "sync" | "pull" | "push"): Promise<Replication.Outcome> {
    this.setState({ status: "syncing", sent: 0, received: 0 });
    const outcome = await this.replication.run(
      mode,
      this.host.db.pouch,
      this.server,
      this.host.deviceId,
      this.callbacks(),
    );
    switch (outcome.status) {
      case "completed":
      case "started":
        this.setState({ status: "idle" });
        break;
      case "locked":
        this.setState({ status: "paused", reason: "locked" });
        this.host.onNotice("Remote server is locked.");
        break;
      case "failed":
        this.setState({ status: "error", error: outcome.error });
        this.host.logs.add("error", `Sync failed (${outcome.error.kind}): ${outcome.error.message}`);
        break;
    }
    return outcome;
  }

  private callbacks(): Replication.Callbacks {
    return {
      onPulled: (notes) => {
        for (const note of notes) void this.reflectPulledNote(note);
      },
      onProgress: (sent, received) => {
        this.setState({ status: "syncing", sent, received });
      },
      onError: (error) => {
        this.host.logs.add("error", `Replication error (${error.kind}): ${error.message}`);
        this.setState({ status: "error", error });
      },
    };
  }

  private async handleVaultEvent(event: EventQueue.Event): Promise<void> {
    await this.activeScan;
    switch (event.kind) {
      case "delete":
        await this.storeDeletion(event.path);
        break;
      case "upsert":
        await this.storeLocalFile(event.path);
        break;
      case "rename":
        await this.storeDeletion(event.oldPath);
        await this.storeLocalFile(event.newPath);
        break;
    }
    if (this.settings.syncMode === "on-events") await this.syncNow();
  }

  private async storeLocalFile(path: string): Promise<void> {
    const file = await this.host.vault.readFile(path);
    if (file === null || (await this.host.vault.isIgnored(file.path, file.size))) return;
    if (this.host.vault.isRecentSelfWrite(file.path, file.mtime)) return;
    await this.host.db.putFile(file);
    this.host.logs.add("debug", `Stored local change: ${file.path}`);
  }

  private async storeDeletion(path: string): Promise<void> {
    if (await this.host.vault.isIgnored(path, 0)) return;
    if (!this.guard.recordDeletion(path)) return;
    if (await this.host.db.markDeleted(path)) this.host.logs.add("debug", `Recorded deletion: ${path}`);
  }

  private async reflectPulledNote(note: CouchDoc.Note): Promise<void> {
    try {
      await this.reflectRemoteNote(note);
    } catch (error) {
      this.host.logs.add("error", `Failed reflecting ${note._id}: ${String(error)}`);
    }
  }

  private async reflectRemoteNote(note: CouchDoc.Note): Promise<void> {
    const resolution = await this.conflicts.resolve(note._id, this.settings.conflictPolicy);
    if (resolution.status === "postponed") return;
    const latest = (await this.host.db.getNote(note._id)) ?? note;
    const vaultPath = PathCodec.fromNote(latest);
    if (await this.host.vault.isIgnored(vaultPath, latest.size)) return;
    if (latest.deleted === true) {
      if (!this.guard.recordDeletion(vaultPath)) return;
      await this.host.vault.deleteFile(vaultPath);
      this.host.logs.add("debug", `Reflected deletion: ${vaultPath}`);
      return;
    }
    const content = await this.host.db.readContent(latest);
    if (content.kind === "missing-chunks") {
      this.host.logs.add("info", `Skipped ${vaultPath}: missing ${content.missingIds.length} chunk(s).`);
      return;
    }
    await this.host.vault.writeFile(vaultPath, content, latest.mtime, latest.ctime);
    this.host.logs.add("debug", `Reflected remote file: ${vaultPath}`);
  }

  private async runVaultScan(): Promise<ScanResult> {
    const localMtimes = new Map<string, number>();
    let uploaded = 0;
    for (const stat of this.host.vault.listFiles()) {
      if (await this.host.vault.isIgnored(stat.path, stat.size)) continue;
      localMtimes.set(stat.path, stat.mtime);
      if (await this.storeIfNewer(stat)) uploaded++;
    }
    let reflected = 0;
    for (const note of await this.host.db.listNotes()) {
      const path = PathCodec.fromNote(note);
      if (note.deleted === true || (await this.host.vault.isIgnored(path, note.size))) continue;
      const localMtime = localMtimes.get(path);
      if (localMtime === undefined || note.mtime > localMtime + MTIME_TOLERANCE_MS) {
        await this.reflectRemoteNote(note);
        reflected++;
      }
    }
    this.host.logs.add("info", `Vault scan complete: ${uploaded} stored, ${reflected} reflected.`);
    return { uploaded, reflected };
  }

  private async storeIfNewer(stat: Vault.FileStat): Promise<boolean> {
    const stored = await this.host.db.findNote(stat.path);
    if (stored !== null && stored.deleted !== true && stat.mtime <= stored.mtime + MTIME_TOLERANCE_MS) return false;
    const file = await this.host.vault.readFile(stat.path);
    if (file === null) return false;
    await this.host.db.putFile(file);
    return true;
  }

  private async withRemote<T>(run: (pouch: Pouch.Database) => Promise<T>): Promise<T> {
    const session = await this.server.connect();
    try {
      return await run(session.pouch);
    } finally {
      await session.close();
    }
  }
}

function guardConfig(settings: Settings.Info): SyncGuard.Config {
  return { enabled: settings.syncGuardEnabled, minimumFiles: settings.syncGuardMinimumFiles };
}
