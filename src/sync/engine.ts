import type PouchDB from "pouchdb-core";
import {
  openConfiguredRemotePouch,
  reclaimUnreachableChunks,
  resetRemoteDatabase,
  writeRemoteLockState,
} from "@/couchdb/client";
import type { FetchLike } from "@/couchdb/fetch";
import { CouchReplicator } from "@/couchdb/replicator";
import type { ReplicatorCallbacks } from "@/couchdb/replicator";
import { isConnectionConfigured, resolveEncryptionConfig, resolveSyncMode } from "@/domain/settings";
import type { KagamiSettings } from "@/domain/settings";
import type { CouchDoc, NoteDoc, ReplicationOutcome, SyncState, VaultEvent } from "@/domain/types";
import { computeMaxPieceSize } from "@/storage/chunker";
import type { LocalDB, LocalDbConfig } from "@/storage/local-db";
import { VaultEventQueue } from "@/vault/event-queue";
import type { ScheduleTimer } from "@/vault/event-queue";
import { SyncGuard } from "@/vault/sync-guard";
import type { VaultAdapter } from "@/vault/vault-io";
import { ConflictResolver } from "./conflicts";
import type { ConflictPrompt } from "./conflicts";
import type { LogStore } from "./log-store";

export interface SyncEngineHost {
  readonly db: LocalDB;
  readonly vault: VaultAdapter;
  readonly logs: LogStore;
  readonly deviceId: string;
  readonly promptConflict: ConflictPrompt;
  readonly onSyncGuardTripped: (deletedPaths: readonly string[]) => void;
  readonly onStateChange: (state: SyncState) => void;
  readonly onNotice: (message: string) => void;
  readonly scheduleTimeout: ScheduleTimer;
  readonly scheduleInterval: ScheduleTimer;
  readonly customFetch?: FetchLike;
}

export class SyncEngine {
  private readonly replicator = new CouchReplicator();
  private readonly conflicts: ConflictResolver;
  private readonly eventQueue: VaultEventQueue;
  readonly syncGuard: SyncGuard;
  private settings: KagamiSettings;
  private state: SyncState = { status: "unconfigured" };
  private cancelPeriodic: (() => void) | undefined;
  private activeScan: Promise<{ readonly uploaded: number; readonly reflected: number }> | undefined;

  constructor(
    private readonly host: SyncEngineHost,
    initialSettings: KagamiSettings,
  ) {
    this.settings = initialSettings;
    this.conflicts = new ConflictResolver(host.db, host.promptConflict);
    this.syncGuard = new SyncGuard(initialSettings.syncGuardEnabled, initialSettings.syncGuardMinimumFiles, (paths) => {
      this.setState({ status: "paused", reason: "sync-guard" });
      void this.replicator.stop();
      host.onSyncGuardTripped(paths);
    });
    this.eventQueue = new VaultEventQueue(async (event) => {
      await this.handleVaultEvent(event);
    }, host.scheduleTimeout);
  }

  get currentState(): SyncState {
    return this.state;
  }

  private setState(next: SyncState): void {
    this.state = next;
    this.host.onStateChange(next);
  }

  private dbConfig(): LocalDbConfig {
    return {
      encryption: resolveEncryptionConfig(this.settings),
      caseSensitive: this.settings.handleFilenameCaseSensitive,
      maxPieceSize: computeMaxPieceSize(this.settings.customChunkSize),
      minChunkSize: this.settings.minimumChunkSize,
    };
  }

  private clearPeriodicTimer(): void {
    this.cancelPeriodic?.();
    this.cancelPeriodic = undefined;
  }

  async applySettings(next: KagamiSettings): Promise<void> {
    this.settings = next;
    this.host.logs.setVerbose(next.showVerboseLog);
    this.syncGuard.configure(next.syncGuardEnabled, next.syncGuardMinimumFiles);
    this.clearPeriodicTimer();
    await this.replicator.stop();

    if (!isConnectionConfigured(next)) {
      this.setState({ status: "unconfigured" });
      return;
    }
    if (next.suspended) {
      this.setState({ status: "paused", reason: "suspended" });
      return;
    }

    const mode = resolveSyncMode(next);
    switch (mode.kind) {
      case "live":
        await this.startLiveSync();
        break;
      case "periodic":
        this.setState({ status: "idle" });
        this.cancelPeriodic = this.host.scheduleInterval(() => {
          void this.syncNow();
        }, mode.intervalMs);
        break;
      case "on-events":
      case "manual":
        this.setState({ status: "idle" });
        break;
    }
  }

  enqueueVaultEvent(event: VaultEvent): void {
    if (!isConnectionConfigured(this.settings) || this.settings.suspended) return;
    this.eventQueue.enqueue(event);
  }

  async flushPendingVaultEvents(): Promise<void> {
    await this.eventQueue.flush();
  }

  private async applyUpsertEvent(path: string, config: LocalDbConfig): Promise<void> {
    const file = await this.host.vault.readFile(path);
    if (file === undefined) return;
    if (await this.host.vault.isIgnored(file.path, file.size)) return;
    if (this.host.vault.isRecentSelfWrite(file.path, file.mtime)) return;
    await this.host.db.putFile(file, config);
    this.host.logs.add(`Stored local change: ${file.path}`, "debug");
  }

  private async applyDeleteEvent(path: string, config: LocalDbConfig): Promise<void> {
    if (await this.host.vault.isIgnored(path)) return;
    if (!this.syncGuard.recordDeletion(path)) return;
    const removed = await this.host.db.markDeleted(path, config);
    if (removed) this.host.logs.add(`Recorded deletion: ${path}`, "debug");
  }

  private async handleVaultEvent(event: VaultEvent): Promise<void> {
    if (this.activeScan !== undefined) await this.activeScan;
    const config = this.dbConfig();
    switch (event.kind) {
      case "delete":
        await this.applyDeleteEvent(event.path, config);
        break;
      case "upsert":
        await this.applyUpsertEvent(event.path, config);
        break;
      case "rename":
        await this.applyDeleteEvent(event.oldPath, config);
        await this.applyUpsertEvent(event.newPath, config);
        break;
    }
    if (this.settings.syncMode === "on-events") await this.syncNow();
  }

  async reflectRemoteNote(note: NoteDoc): Promise<void> {
    const config = this.dbConfig();
    const resolution = await this.conflicts.resolveIfConflicted(note._id, this.settings.conflictPolicy, config);
    if (resolution.status === "postponed") return;

    const latest = (await this.host.db.getNoteById(note._id)) ?? note;
    const vaultPath = this.host.db.getPathForDoc(latest);
    if (await this.host.vault.isIgnored(vaultPath, latest.size)) return;

    if (latest.deleted === true) {
      if (!this.syncGuard.recordDeletion(vaultPath)) return;
      await this.host.vault.deleteFile(vaultPath);
      this.host.logs.add(`Reflected deletion: ${vaultPath}`, "debug");
      return;
    }

    const content = await this.host.db.readNoteContent(latest);
    if (content.kind === "missing-chunks") {
      this.host.logs.add(`Skipped ${vaultPath}: missing ${content.missingIds.length} chunk(s).`, "info");
      return;
    }
    await this.host.vault.writeFile(vaultPath, content, latest.mtime, latest.ctime);
    this.host.logs.add(`Reflected remote file: ${vaultPath}`, "debug");
  }

  private async storeNewerLocalFiles(
    config: LocalDbConfig,
  ): Promise<{ localFiles: Map<string, number>; uploaded: number }> {
    const localFiles = new Map<string, number>();
    let uploaded = 0;
    for (const stat of this.host.vault.listFiles()) {
      if (await this.host.vault.isIgnored(stat.path, stat.size)) continue;
      localFiles.set(stat.path, stat.mtime);
      const existing = await this.host.db.getNoteByPath(stat.path, config);
      if (existing === undefined || existing.deleted === true || stat.mtime > existing.mtime + 2000) {
        const file = await this.host.vault.readFile(stat.path);
        if (file !== undefined) {
          await this.host.db.putFile(file, config);
          uploaded++;
        }
      }
    }
    return { localFiles, uploaded };
  }

  async scanVault(): Promise<{ readonly uploaded: number; readonly reflected: number }> {
    if (this.activeScan !== undefined) return await this.activeScan;
    this.activeScan = this.runVaultScan();
    try {
      return await this.activeScan;
    } finally {
      this.activeScan = undefined;
    }
  }

  private async runVaultScan(): Promise<{ readonly uploaded: number; readonly reflected: number }> {
    const config = this.dbConfig();
    const { localFiles, uploaded } = await this.storeNewerLocalFiles(config);
    let reflected = 0;
    for (const note of await this.host.db.listNotes(true)) {
      const path = this.host.db.getPathForDoc(note);
      if (note.deleted === true || (await this.host.vault.isIgnored(path, note.size))) continue;
      const localMtime = localFiles.get(path);
      if (localMtime === undefined || note.mtime > localMtime + 2000) {
        await this.reflectRemoteNote(note);
        reflected++;
      }
    }
    this.host.logs.add(`Vault scan complete: ${uploaded} stored, ${reflected} reflected.`, "info");
    return { uploaded, reflected };
  }

  private async reflectPulledNoteSafely(doc: NoteDoc): Promise<void> {
    try {
      await this.reflectRemoteNote(doc);
    } catch (error) {
      this.host.logs.add(`Failed reflecting ${doc._id}: ${String(error)}`, "error");
    }
  }

  private makeCallbacks(mode: "live" | "syncing"): ReplicatorCallbacks {
    return {
      onPulledDocs: (docs) => {
        for (const doc of docs) void this.reflectPulledNoteSafely(doc);
      },
      onProgress: (sent, received) => {
        this.setState(mode === "live" ? { status: "live", sent, received } : { status: "syncing", sent, received });
      },
      onError: (error) => {
        this.host.logs.add(`Replication error (${error.kind}): ${error.message}`, "error");
        this.setState({ status: "error", error });
      },
    };
  }

  async syncNow(): Promise<ReplicationOutcome> {
    if (!isConnectionConfigured(this.settings)) {
      return { status: "failed", error: { kind: "protocol", message: "CouchDB is not configured." } };
    }
    if (this.activeScan !== undefined) await this.activeScan;
    await this.eventQueue.flush();
    this.setState({ status: "syncing", sent: 0, received: 0 });
    const { db, deviceId, customFetch } = this.host;
    const outcome = await this.replicator.syncOnce(
      db.pouch,
      this.settings,
      deviceId,
      this.makeCallbacks("syncing"),
      customFetch,
    );
    this.applyOutcomeState(outcome);
    return outcome;
  }

  private async startLiveSync(): Promise<void> {
    this.setState({ status: "live", sent: 0, received: 0 });
    const { db, deviceId, customFetch } = this.host;
    const outcome = await this.replicator.startLive(
      db.pouch,
      this.settings,
      deviceId,
      this.makeCallbacks("live"),
      customFetch,
    );
    if (outcome.status === "locked") {
      this.setState({ status: "paused", reason: "locked" });
      this.host.onNotice("Remote server is locked. Unlock or mark this device resolved in settings.");
    } else if (outcome.status === "failed") {
      this.setState({ status: "error", error: outcome.error });
    }
  }

  private applyOutcomeState(outcome: ReplicationOutcome): void {
    switch (outcome.status) {
      case "completed":
        this.setState({ status: "idle", lastSyncedAt: Date.now() });
        break;
      case "cancelled":
        this.setState({ status: "idle" });
        break;
      case "locked":
        this.setState({ status: "paused", reason: "locked" });
        this.host.onNotice("Remote server is locked.");
        break;
      case "failed":
        this.setState({ status: "error", error: outcome.error });
        this.host.logs.add(`Sync failed (${outcome.error.kind}): ${outcome.error.message}`, "error");
        break;
    }
  }

  async rebuild(direction: "pull" | "push", recreateLocalDb: () => Promise<LocalDB>): Promise<ReplicationOutcome> {
    await this.replicator.stop();
    if (direction === "push") await resetRemoteDatabase(this.settings);
    const freshDb = await recreateLocalDb();
    if (direction === "push") await this.scanVault();
    this.setState({ status: "syncing", sent: 0, received: 0 });
    const callbacks = this.makeCallbacks("syncing");
    const outcome =
      direction === "pull"
        ? await this.replicator.pullAll(freshDb.pouch, this.settings, callbacks, this.host.customFetch)
        : await this.replicator.pushAll(freshDb.pouch, this.settings, callbacks, this.host.customFetch);
    if (direction === "pull" && outcome.status === "completed") await this.scanVault();
    this.applyOutcomeState(outcome);
    return outcome;
  }

  private async withRemote<T>(run: (remote: PouchDB.Database<CouchDoc>) => Promise<T>): Promise<T> {
    const opened = await openConfiguredRemotePouch(this.settings, this.host.customFetch);
    try {
      return await run(opened.remote);
    } finally {
      await opened.close();
    }
  }

  async setServerLock(locked: boolean): Promise<void> {
    await this.withRemote(async (remote) => {
      await writeRemoteLockState(remote, locked, this.host.deviceId);
    });
  }

  async reclaimServerSpace(): Promise<number> {
    return await this.withRemote(async (remote) => {
      const { deletedChunks } = await reclaimUnreachableChunks(remote);
      this.host.onNotice(`Reclaimed ${deletedChunks} unreachable chunk(s) and compacted remote database.`);
      return deletedChunks;
    });
  }

  async pauseForBackground(): Promise<void> {
    if (this.settings.keepReplicationActiveInBackground) return;
    this.clearPeriodicTimer();
    await this.replicator.stop();
    if (this.state.status === "live" || this.state.status === "syncing") {
      this.setState({ status: "paused", reason: "background" });
    }
  }

  async resumeFromBackground(): Promise<void> {
    if (this.state.status === "paused" && this.state.reason === "background") {
      await this.applySettings(this.settings);
    }
  }

  async abortActiveSync(): Promise<void> {
    await this.replicator.stop();
    this.setState({ status: "idle" });
  }

  async dispose(): Promise<void> {
    this.clearPeriodicTimer();
    this.eventQueue.stop();
    await this.replicator.stop();
  }
}
