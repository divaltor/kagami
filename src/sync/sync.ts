import type { Http } from "@/couchdb/http";
import { CouchRemote } from "@/couchdb/remote";
import { Replication } from "@/couchdb/replication";
import { Settings } from "@/domain/settings";
import { LocalDb } from "@/storage/local-db";
import type { Pouch } from "@/storage/pouchdb";
import { EventQueue } from "@/vault/event-queue";
import { SyncGuard } from "@/vault/sync-guard";
import type { Vault } from "@/vault/vault";
import type { Conflicts } from "@/sync/conflicts";
import type { Log } from "@/sync/log";
import { Reflector } from "@/sync/reflector";

export * as Sync from "@/sync/sync";

export type State =
  | { readonly status: "unconfigured" }
  | { readonly status: "idle" }
  | { readonly status: "syncing"; readonly sent: number; readonly received: number }
  | { readonly status: "live"; readonly sent: number; readonly received: number }
  | { readonly status: "paused"; readonly reason: "suspended" | "background" | "sync-guard" | "locked" }
  | { readonly status: "error"; readonly error: Replication.Failure };

export type ScanResult = Reflector.ScanResult;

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
  private readonly reflector: Reflector.Mirror;
  private readonly queue: EventQueue.Queue;
  private readonly guard: SyncGuard.Guard;
  private settings: Settings.Info;
  private server: CouchRemote.Server;
  private current: State = { status: "unconfigured" };
  private cancelPeriodic: EventQueue.Cancel | null = null;
  private activeScan: Promise<ScanResult> | null = null;
  private hidden = false;

  constructor(
    private readonly host: Host,
    settings: Settings.Info,
  ) {
    this.settings = settings;
    this.server = new CouchRemote.Server(settings, host.transport);
    this.guard = new SyncGuard.Guard(guardConfig(settings), (paths) => {
      this.setState({ status: "paused", reason: "sync-guard" });
      void this.replication.stop();
      host.onSyncGuardTripped(paths);
    });
    this.reflector = new Reflector.Mirror({
      db: host.db,
      vault: host.vault,
      logs: host.logs,
      guard: this.guard,
      promptConflict: host.promptConflict,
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
    this.activeScan ??= this.reflector.scan(this.settings.conflictPolicy).finally(() => {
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
    const outcome = await this.replicate("sync");
    await this.resumeLiveIfNeeded(outcome);
    return outcome;
  }

  async rebuild(direction: "pull" | "push"): Promise<Replication.Outcome> {
    this.stopPeriodic();
    await this.replication.stop();
    this.reflector.clear();
    if (direction === "push") await this.server.recreate();
    await this.host.db.reset();
    if (direction === "push") await this.scanVault();
    const outcome = await this.replicate(direction);
    if (direction === "pull" && outcome.status === "completed") await this.scanVault();
    if (outcome.status === "completed" && this.current.status === "idle") {
      if (this.shouldPauseInBackground()) this.setState({ status: "paused", reason: "background" });
      else await this.applySettings(this.settings);
    }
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
    this.hidden = true;
    if (this.settings.keepReplicationActiveInBackground) return;
    const shouldResume = this.isActiveForBackground();
    await this.queue.flush();
    if (!this.isHidden()) return;
    this.stopPeriodic();
    await this.replication.stop();
    if (!this.isHidden()) {
      if (shouldResume) await this.applySettings(this.settings);
      return;
    }
    if (shouldResume && this.current.status !== "paused") this.setState({ status: "paused", reason: "background" });
  }

  async resumeFromBackground(): Promise<void> {
    this.hidden = false;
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
    this.reflector.clear();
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

  private isHidden(): boolean {
    return this.hidden;
  }

  private isActiveForBackground(): boolean {
    switch (this.current.status) {
      case "live":
      case "syncing":
      case "error":
        return true;
      case "idle":
        return this.cancelPeriodic !== null;
      case "unconfigured":
      case "paused":
        return false;
    }
  }

  private shouldPauseInBackground(): boolean {
    return this.hidden && !this.settings.keepReplicationActiveInBackground;
  }

  private async resumeLiveIfNeeded(outcome: Replication.Outcome): Promise<void> {
    if (outcome.status !== "completed" || this.current.status !== "idle") return;
    if (!Settings.isConnected(this.settings) || this.settings.suspended) return;
    if (this.shouldPauseInBackground()) {
      if (this.settings.syncMode === "live") this.setState({ status: "paused", reason: "background" });
      return;
    }
    if (this.settings.syncMode === "live") await this.startLive();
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
      onPulled: (notes, chunkIds) => {
        for (const note of notes) void this.reflector.reflectPulled(note, this.settings.conflictPolicy);
        if (chunkIds.length > 0) this.reflector.retryReady(chunkIds, this.settings.conflictPolicy);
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
