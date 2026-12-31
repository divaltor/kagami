import { REMOTE_COUCHDB } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { DocumentID, EntryDoc, EntryLeaf } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { LiveSyncCommands } from "@/features/livesync-commands";
import { EVENT_REQUEST_PERFORM_GC_V3, eventHub } from "@/common/events";
import type { LiveSyncCouchDBReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/livesync-replicator";
import type { ReplicatorInstance } from "@vrtmrz/livesync-commonlib/replication";
import { delay } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { ensureLocalDatabaseMaintenancePrerequisites } from "./maintenance-prerequisites";

type CouchDBCompactionReplicator = ReplicatorInstance &
  Pick<LiveSyncCouchDBReplicator, "connectRemoteCouchDBWithSetting">;

type CouchDBGarbageCollectionReplicator = ReplicatorInstance &
  Pick<LiveSyncCouchDBReplicator, "getConnectedDeviceList" | "openOneShotReplication">;

const GC_DELETION_BATCH_SIZE = 100;
const GC_REPORTED_FAILURE_LIMIT = 10;

const GC_PROGRESS_NOTE = `Device progress is the last server sequence each device reported when it last synchronised. It is not a live lock: a device that is offline now may still send references to deleted chunks when it reconnects.`;

type ChunkDeletionFailure = { id: string; conflict: boolean; reason: string };

async function readUpdateSequence(database: PouchDB.Database<EntryDoc>): Promise<string | number | undefined> {
  if (typeof database.info !== "function") return undefined;
  return (await database.info()).update_seq;
}

function describeDeletionFailure(
  id: string,
  result: PouchDB.Core.Response | PouchDB.Core.Error | undefined,
): ChunkDeletionFailure {
  if (!result) return { id, conflict: false, reason: "no result returned" };
  const error = result as PouchDB.Core.Error;
  return {
    id,
    conflict: error.status === 409 || error.name === "conflict",
    reason: error.reason ?? error.message ?? error.name ?? "unknown error",
  };
}

function canCompactCouchDBRemote(replicator: ReplicatorInstance): replicator is CouchDBCompactionReplicator {
  return (
    "connectRemoteCouchDBWithSetting" in replicator && typeof replicator.connectRemoteCouchDBWithSetting === "function"
  );
}

function canRunCouchDBGarbageCollection(
  replicator: ReplicatorInstance,
): replicator is CouchDBGarbageCollectionReplicator {
  return (
    "getConnectedDeviceList" in replicator &&
    typeof replicator.getConnectedDeviceList === "function" &&
    "openOneShotReplication" in replicator &&
    typeof replicator.openOneShotReplication === "function"
  );
}

export class LocalDatabaseMaintenance extends LiveSyncCommands {
  onunload(): void {
    // NO OP.
  }
  onload(): void | Promise<void> {
    this.services.API.addCommand({
      id: "gc-v3",
      name: "Reclaim server space",
      icon: "trash-2",
      checkCallback: (checking) => {
        const isApplicableRemote = this.settings.remoteType === REMOTE_COUCHDB;
        if (!this._isDatabaseReady() || !isApplicableRemote) {
          return false;
        }
        if (!checking) {
          void this.gcv3();
        }
        return true;
      },
    });
    eventHub.onEvent(EVENT_REQUEST_PERFORM_GC_V3, () => this.gcv3());
  }

  clearHash() {
    this.localDatabase.clearCaches();
  }

  async ensureAvailable(operationName: string) {
    return await ensureLocalDatabaseMaintenancePrerequisites({
      operationName,
      settings: this.settings,
      askSelectStringDialogue: this.core.confirm.askSelectStringDialogue.bind(this.core.confirm),
      applyPartial: async (settings, saveImmediately) => {
        await this.core.services.setting.applyPartial(settings, saveImmediately);
        Object.assign(this.core.settings, settings);
      },
    });
  }

  async compactDatabase() {
    const replicator = this.core.replicator;
    if (!canCompactCouchDBRemote(replicator)) return;
    const remote = await replicator.connectRemoteCouchDBWithSetting(this.settings, false, false, true);
    if (!remote) {
      this._notice("Failed to connect to remote for compaction.", "gc-compact");
      return;
    }
    if (typeof remote === "string") {
      this._notice(`Failed to connect to remote for compaction. ${remote}`, "gc-compact");
      return;
    }
    try {
      const compactResult = await remote.db.compact({
        interval: 1000,
      });
      // Probably no need to wait, but just in case.
      let timeout = 2 * 60 * 1000; // 2 minutes
      for (;;) {
        const status = await remote.db.info();
        if ("compact_running" in status && status?.compact_running) {
          this._notice("Compaction in progress on remote database...", "gc-compact");
          await delay(2000);
          timeout -= 2000;
          if (timeout <= 0) {
            this._notice("Compaction on remote database timed out.", "gc-compact");
            return;
          }
        } else {
          break;
        }
      }
      if (compactResult && "ok" in compactResult) {
        this._notice("Compaction on remote database completed successfully.", "gc-compact");
      } else {
        this._notice("Compaction on remote database failed.", "gc-compact");
      }
    } finally {
      await remote.db.close();
    }
  }

  async gcv3() {
    const replicator = this.core.replicator;
    if (this.settings.remoteType !== REMOTE_COUCHDB || !canRunCouchDBGarbageCollection(replicator)) return;
    if (!(await this.ensureAvailable("Garbage Collection"))) return;
    // Start one-shot replication to ensure all changes are synced before GC.
    const r0 = await replicator.openOneShotReplication(this.settings, false, false, "sync");
    if (!r0) {
      this._notice("Failed to start one-shot replication before Garbage Collection. Garbage Collection Cancelled.");
      return;
    }

    // Delete the chunk, but first verify the following:
    // Fetch the list of accepted nodes from the replicator.
    const OPTION_CANCEL = "Cancel Garbage Collection";
    const info = await replicator.getConnectedDeviceList();
    if (!info) {
      this._notice("No connected device information found. Cancelling Garbage Collection.");
      return;
    }
    const { accepted_nodes, node_info } = info;
    //1. Compare accepted_nodes and node_info, and confirm whether it is acceptable to delete nodes not present in node_info.
    const infoMissingNodes = [] as string[];
    for (const node of accepted_nodes) {
      if (!(node in node_info)) {
        infoMissingNodes.push(node);
      }
    }
    if (infoMissingNodes.length > 0) {
      const message = `The following accepted nodes are missing its node information:\n- ${infoMissingNodes.join("\n- ")}\n\nThis indicates that they have not been connected for some time or have been left on an older version.
It is preferable to update all devices if possible. If you have any devices that are no longer in use, you can clear all accepted nodes by locking the remote once.`;

      const OPTION_IGNORE = "Ignore and Proceed";
      // const OPTION_DELETE = "Delete them and proceed";
      const buttons = [OPTION_CANCEL, OPTION_IGNORE] as const;
      const result = await this.core.confirm.askSelectStringDialogue(message, buttons, {
        title: "Node Information Missing",
        defaultAction: OPTION_CANCEL,
      });
      if (result === OPTION_CANCEL) {
        this._notice("Garbage Collection cancelled by user.");
        return;
      } else if (result === OPTION_IGNORE) {
        this._notice("Proceeding with Garbage Collection, ignoring missing nodes.");
      }
    }

    //2. Check whether the progress values in NodeData are roughly the same (only the numerical part is needed).
    const progressValues = Object.values(node_info).map((entry) => {
      const progress = typeof entry.progress === "string" ? entry.progress.split("-")[0] : "";
      return /^\d+$/u.test(progress) ? Number(progress) : Number.NaN;
    });
    if (progressValues.length === 0 || progressValues.some((progress) => !Number.isSafeInteger(progress))) {
      this._notice("No connected device information found. Cancelling Garbage Collection.");
      return;
    }
    const maxProgress = Math.max(...progressValues);
    const minProgress = Math.min(...progressValues);
    const progressDifference = maxProgress - minProgress;
    const OPTION_PROCEED = "Proceed Garbage Collection";
    //   - If they differ significantly, the node may not have completed synchronisation, potentially causing conflicts. Display a confirmation dialog as a precaution.
    // - If they are not significantly different, display the standard confirmation dialogue message.

    const detail = `> [!INFO]- The connected devices have been detected as follows:
${Object.entries(node_info)
  .map(
    ([nodeId, nodeData]) =>
      `> - Device: ${nodeData.device_name} (Node ID: ${nodeId})
>   - Obsidian version: ${nodeData.app_version}
>   - Plug-in version: ${nodeData.plugin_version}
>   - Progress: ${nodeData.progress.split("-")[0]}`,
  )
  .join("\n")}
`;
    const message =
      progressDifference !== 0
        ? `Some devices have differing progress values (max: ${maxProgress}, min: ${minProgress}).
This may indicate that some devices have not completed synchronisation, which could lead to conflicts. Strongly recommend confirming that all devices are synchronised before proceeding.`
        : `All devices have the same progress value (${maxProgress}). Your devices seem to be synchronised. And be able to proceed with Garbage Collection.`;
    const buttons = [OPTION_PROCEED, OPTION_CANCEL] as const;
    const defaultAction = progressDifference !== 0 ? OPTION_CANCEL : OPTION_PROCEED;
    const result = await this.core.confirm.askSelectStringDialogue(
      `${message}\n\n${GC_PROGRESS_NOTE}\n\n${detail}`,
      buttons,
      {
        title: "Garbage Collection Confirmation",
        defaultAction,
      },
    );
    if (result !== OPTION_PROCEED) {
      this._notice("Garbage Collection cancelled by user.");
      return;
    }
    this._notice("Proceeding with Garbage Collection.");
    //-  3. Once OK is confirmed in the dialogue, execute the chunk deletion. This is performed on the local database and immediately reflected on the remote. After reflecting on the remote, perform compaction.
    let deletedAll: boolean;
    try {
      deletedAll = await this.withLocalProcessingSuspended(() => this.deleteUnreachableChunks());
    } catch (error) {
      this._notice(`Garbage Collection aborted: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!deletedAll) return;
    // Send changes to remote
    const r = await replicator.openOneShotReplication(this.settings, false, false, "pushOnly");
    // Wait for replication to complete
    if (!r) {
      this._notice("Failed to start replication after Garbage Collection.");
      return;
    }
    // Perform compaction
    await this.compactDatabase();
    this.clearHash();
  }

  /** Pause file and replication processing so that no local writer races the scan-and-delete section. */
  private async withLocalProcessingSuspended<T>(task: () => Promise<T>): Promise<T> {
    const appLifecycle = this.services?.appLifecycle;
    if (typeof appLifecycle?.setSuspended !== "function") return await task();
    // `setSuspended` returns the previous explicit state. `isSuspended()` would also report an
    // unconfigured Vault, which must not be turned into an explicit suspension here.
    const wasSuspended = appLifecycle.setSuspended(true);
    try {
      return await task();
    } finally {
      appLifecycle.setSuspended(wasSuspended);
    }
  }

  /** @returns whether every unreachable chunk has been deleted from the local database. */
  private async deleteUnreachableChunks(): Promise<boolean> {
    const gcStartTime = Date.now();
    const localDatabase = this.localDatabase.localDatabase;
    const sequenceBeforeScan = await readUpdateSequence(localDatabase);
    // Use the revision-aware reachability scan. Reading only winning revisions
    // would make chunks used exclusively by live conflict branches look unused.
    const { used: usedChunks, existing: allChunks } = await this.localDatabase.allChunks();
    this._notice(
      `Garbage Collection: Scanning completed. Total chunks: ${allChunks.size}, Used chunks: ${usedChunks.size}`,
      "gc-scanning",
    );

    const unusedChunks = [...allChunks.entries()].filter(([chunkId]) => !usedChunks.has(chunkId));
    this._notice(`Garbage Collection: Found ${unusedChunks.length} unused chunks to delete.`, "gc-scanning");
    const sequenceAfterScan = await readUpdateSequence(localDatabase);
    if (sequenceAfterScan !== sequenceBeforeScan) {
      this._notice(
        `Garbage Collection cancelled: the local database changed while scanning (update sequence ${String(sequenceBeforeScan)} to ${String(sequenceAfterScan)}). No chunks were deleted. Please run it again.`,
      );
      return false;
    }
    const deleteChunkDocs = unusedChunks.map(
      ([chunkId, chunk]) =>
        ({
          _id: chunkId as DocumentID,
          _deleted: true,
          _rev: chunk._rev,
        }) as EntryLeaf,
    );
    let deletedCount = 0;
    const failures: ChunkDeletionFailure[] = [];
    for (let start = 0; start < deleteChunkDocs.length && failures.length === 0; start += GC_DELETION_BATCH_SIZE) {
      const batch = deleteChunkDocs.slice(start, start + GC_DELETION_BATCH_SIZE);
      const response = await localDatabase.bulkDocs(batch);
      batch.forEach(({ _id }, index) => {
        const result = response[index];
        if (result && "ok" in result && result.ok) {
          deletedCount++;
        } else {
          failures.push(describeDeletionFailure(_id, result));
        }
      });
    }
    const seconds = (Date.now() - gcStartTime) / 1000;
    if (failures.length > 0) {
      const conflicts = failures.filter(({ conflict }) => conflict).length;
      const reported = failures
        .slice(0, GC_REPORTED_FAILURE_LIMIT)
        .map(({ id, reason }) => `- ${id}: ${reason}`)
        .join("\n");
      const omitted = failures.length - GC_REPORTED_FAILURE_LIMIT;
      this._notice(
        `Garbage Collection stopped: ${failures.length} chunk deletions failed (${conflicts} conflicts, ${failures.length - conflicts} other errors). Deleted chunks: ${deletedCount} / ${unusedChunks.length}. The remote has not been updated or compacted. Time taken: ${seconds} seconds.\n${reported}${omitted > 0 ? `\n- and ${omitted} more` : ""}`,
      );
      return false;
    }
    this._notice(
      `Garbage Collection completed. Deleted chunks: ${deletedCount} / ${unusedChunks.length}. Time taken: ${seconds} seconds.`,
    );
    return true;
  }
}
