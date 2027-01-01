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
}

interface Machine {
  lifecycle: "active" | "disposed";
  visibility: "foreground" | "background";
  epoch: number;
}

const CANCELLED: Replication.Outcome = { status: "cancelled" };

export class Engine {
  private readonly replication = new Replication.Runner();
  private readonly reflector: Reflector.Mirror;
  private readonly queue: EventQueue.Queue;
  private readonly guard: SyncGuard.Guard;
  private readonly machine: Machine = { lifecycle: "active", visibility: "foreground", epoch: 0 };
  private settings: Settings.Info;
  private server: CouchRemote.Server;
  private current: State = { status: "unconfigured" };
  private activeScan: Promise<ScanResult> | null = null;

  constructor(
    private readonly host: Host,
    settings: Settings.Info,
  ) {
    this.settings = settings;
    this.server = new CouchRemote.Server(settings, host.transport);
    this.guard = new SyncGuard.Guard(guardConfig(settings), (paths) => {
      if (this.isDisposed()) return;
      this.advance();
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
    if (this.isDisposed()) return;
    this.configure(next);
    const epoch = this.advance();
    await this.replication.stop();
    if (this.stale(epoch)) return;
    await this.settle();
  }

  async resumeAfterSyncGuard(): Promise<void> {
    this.guard.bypass();
    await this.applySettings(this.settings);
  }

  enqueueVaultEvent(event: EventQueue.Event): void {
    if (this.isDisposed() || !Settings.isConnected(this.settings) || this.settings.suspended) return;
    if (this.guard.state.status === "tripped") return;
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
    if (this.isDisposed()) return CANCELLED;
    if (!Settings.isConnected(this.settings)) {
      return { status: "failed", error: { kind: "protocol", message: "CouchDB is not configured.", cause: null } };
    }
    const epoch = this.machine.epoch;
    await this.activeScan;
    await this.queue.flush();
    if (this.stale(epoch)) return CANCELLED;
    const outcome = await this.replicate("sync");
    await this.resumeLiveIfNeeded(outcome, epoch);
    return outcome;
  }

  async rebuild(direction: "pull" | "push"): Promise<Replication.Outcome> {
    if (this.isDisposed()) return CANCELLED;
    this.advance();
    await this.replication.stop();
    this.reflector.clear();
    if (direction === "push") await this.server.recreate();
    await this.host.db.reset();
    if (direction === "push") await this.scanVault();
    if (this.isDisposed()) return CANCELLED;
    const outcome = await this.replicate(direction);
    const afterReplicate = this.machine.epoch;
    if (direction === "pull" && outcome.status === "completed" && !this.isDisposed()) await this.scanVault();
    await this.resumeLiveIfNeeded(outcome, afterReplicate);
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
    if (this.isDisposed()) return;
    this.machine.visibility = "background";
    if (this.settings.keepReplicationActiveInBackground) return;
    const epoch = this.advance();
    const wasActive = this.isActiveForBackground();
    await this.queue.flush();
    if (this.stale(epoch)) return;
    if (wasActive) this.setState({ status: "paused", reason: "background" });
    await this.replication.stop();
  }

  async resumeFromBackground(): Promise<void> {
    if (this.isDisposed()) return;
    this.machine.visibility = "foreground";
    if (!this.settings.keepReplicationActiveInBackground) this.advance();
    if (this.current.status === "paused" && this.current.reason === "background") {
      await this.applySettings(this.settings);
    }
  }

  async abortActiveSync(): Promise<void> {
    if (this.isDisposed()) return;
    const epoch = this.advance();
    await this.replication.stop();
    if (this.stale(epoch)) return;
    const desired = this.desiredState();
    this.setState(desired === "live" ? { status: "idle" } : desired);
  }

  async dispose(): Promise<void> {
    this.machine.lifecycle = "disposed";
    this.advance();
    this.queue.stop();
    this.reflector.clear();
    await this.replication.stop();
  }

  private setState(next: State): void {
    if (this.isDisposed()) return;
    this.current = next;
    this.host.onStateChange(next);
  }

  private isDisposed(): boolean {
    return this.machine.lifecycle === "disposed";
  }

  private advance(): number {
    this.machine.epoch++;
    return this.machine.epoch;
  }

  private stale(epoch: number): boolean {
    return this.machine.epoch !== epoch;
  }

  private desiredState(): State | "live" {
    if (!Settings.isConnected(this.settings)) return { status: "unconfigured" };
    if (this.guard.state.status === "tripped") return { status: "paused", reason: "sync-guard" };
    if (this.settings.suspended) return { status: "paused", reason: "suspended" };
    if (this.machine.visibility === "background" && !this.settings.keepReplicationActiveInBackground) {
      return { status: "paused", reason: "background" };
    }
    return "live";
  }

  private async settle(): Promise<void> {
    const desired = this.desiredState();
    if (desired === "live") await this.startLive();
    else this.setState(desired);
  }

  private isActiveForBackground(): boolean {
    switch (this.current.status) {
      case "live":
      case "syncing":
      case "error":
        return true;
      case "idle":
      case "unconfigured":
      case "paused":
        return false;
    }
  }

  private async resumeLiveIfNeeded(outcome: Replication.Outcome, epoch: number): Promise<void> {
    if (outcome.status !== "completed" || this.stale(epoch) || this.current.status !== "idle") return;
    await this.settle();
  }

  private async startLive(): Promise<void> {
    this.setState({ status: "live", sent: 0, received: 0 });
    const outcome = await this.replication.run("live", this.host.db.pouch, this.server, this.host.deviceId, {
      ...this.callbacks(),
      onProgress: (sent, received) => {
        this.setState({ status: "live", sent, received });
      },
    });
    switch (outcome.status) {
      case "locked":
        this.setState({ status: "paused", reason: "locked" });
        this.host.onNotice("Remote server is locked. Unlock or mark this device resolved in settings.");
        break;
      case "failed":
        this.host.logs.add("error", `Live sync failed (${outcome.error.kind}): ${outcome.error.message}`);
        this.setState({ status: "error", error: outcome.error });
        break;
      case "completed":
      case "started":
      case "cancelled":
        break;
    }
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
      case "cancelled":
        break;
    }
    return outcome;
  }

  private callbacks(): Replication.Callbacks {
    return {
      onPulled: (notes, chunkIds) => {
        if (this.isDisposed()) return;
        for (const note of notes) void this.reflector.reflectPulled(note, this.settings.conflictPolicy);
        if (chunkIds.length > 0) this.reflector.retryReady(chunkIds, this.settings.conflictPolicy);
      },
      onProgress: (sent, received) => {
        this.setState({ status: "syncing", sent, received });
      },
      onError: (error) => {
        if (this.isDisposed()) return;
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
