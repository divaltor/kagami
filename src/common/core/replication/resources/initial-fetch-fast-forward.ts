import type { InitialFetchFastForwardResourceFactory } from "@vrtmrz/livesync-commonlib/replication";
import { LiveSyncCouchDBReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/livesync-replicator";
import type { LiveSyncCouchDBReplicatorEnv } from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/livesync-replicator";
import { snapshotRemoteSettings } from "./shared";

/** Create a private CouchDB Replicator for a fresh Fast Fetch checkpoint handoff. */
export function createCouchDBInitialFetchFastForwardResourceFactory(
  host: LiveSyncCouchDBReplicatorEnv,
): InitialFetchFastForwardResourceFactory {
  return (setting) => {
    const snapshot = snapshotRemoteSettings(setting);
    const replicator = new LiveSyncCouchDBReplicator(host);
    return Promise.resolve(replicator.createInitialFetchFastForwardResource(snapshot));
  };
}
