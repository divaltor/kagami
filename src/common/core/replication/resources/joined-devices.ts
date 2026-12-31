import type { RemoteDBSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type {
  JoinedDevicesResource,
  JoinedDevicesResourceFactory,
  JoinedDevicesSnapshot,
  ForgetJoinedDeviceResult,
} from "@vrtmrz/livesync-commonlib/replication";
import { LiveSyncCouchDBReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/livesync-replicator";
import type { LiveSyncCouchDBReplicatorEnv } from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/livesync-replicator";
import { createReplicatorDisposer, snapshotRemoteSettings } from "./shared";
import type { ResourceReplicator } from "./shared";

interface JoinedDevicesReplicator extends ResourceReplicator {
  getJoinedDevices(setting: RemoteDBSettings): Promise<JoinedDevicesSnapshot>;
  forgetJoinedDevice(setting: RemoteDBSettings, deviceId: string): Promise<ForgetJoinedDeviceResult>;
}

function createResource(replicator: JoinedDevicesReplicator, snapshot: RemoteDBSettings): JoinedDevicesResource {
  return {
    read: () => replicator.getJoinedDevices(snapshot),
    forget: (deviceId) => replicator.forgetJoinedDevice(snapshot, deviceId),
    dispose: createReplicatorDisposer(replicator),
  };
}

export function createCouchDBJoinedDevicesResourceFactory(
  host: LiveSyncCouchDBReplicatorEnv,
): JoinedDevicesResourceFactory {
  return (setting) =>
    Promise.resolve(createResource(new LiveSyncCouchDBReplicator(host), snapshotRemoteSettings(setting)));
}
