import type { EncryptionSettings, ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/settings";
import { upsertRemoteConfigurationInPlace } from "@vrtmrz/livesync-commonlib/remote-configurations";
import type { RemoteConfiguration } from "@vrtmrz/livesync-commonlib/remote-configurations";
import { pickCouchDBSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { ConnectionStringParser } from "@vrtmrz/livesync-commonlib/compat/common/connection-string";

/** Keep the active CouchDB profile in step with the single connection editor. */
export function updateSingleCouchDBConnection(draft: ObsidianLiveSyncSettings): SetupSettings {
  const active = draft.remoteConfigurations?.[draft.activeConfigurationId];
  const id = active && ConnectionStringParser.parse(active.uri).type === "couchdb" ? active.id : undefined;
  const profile = upsertRemoteConfigurationInPlace(draft, "couchdb", { id, activate: true });
  return {
    ...pickCouchDBSyncSettings(draft),
    remoteType: draft.remoteType,
    activeConfigurationId: profile.id,
    remoteConfigurations: { [profile.id]: profile },
  };
}

type SetupSettings = Partial<ObsidianLiveSyncSettings>;

/**
 * Collect the profile row and fields accepted in the wizard. A direct profile edit can skip the encryption
 * dialogue, so only include encryption fields when the caller supplies that dialogue's result.
 */
function acceptedProfileSettings(
  draft: ObsidianLiveSyncSettings,
  profile: RemoteConfiguration,
  activate: boolean,
  initialSetup: boolean,
  encryption?: EncryptionSettings,
): SetupSettings {
  const accepted: SetupSettings = { ...encryption, remoteConfigurations: { [profile.id]: profile } };
  if (activate) {
    accepted.activeConfigurationId = profile.id;
    accepted.remoteType = draft.remoteType;
    if (initialSetup) {
      accepted.pathNormalizationVersion = draft.pathNormalizationVersion;
    }
  }
  return accepted;
}

/** Add a CouchDB profile to the draft. Accept its connection fields when it becomes the main remote. */
export function prepareManualStorageProfile(
  draft: ObsidianLiveSyncSettings,
  type: "couchdb",
  activate: boolean,
  initialSetup: boolean,
  encryption?: EncryptionSettings,
): SetupSettings {
  const profile = upsertRemoteConfigurationInPlace(draft, type, { activate });
  const accepted = acceptedProfileSettings(draft, profile, activate, initialSetup, encryption);
  if (activate) {
    const connection = pickCouchDBSyncSettings(draft);
    Object.assign(accepted, connection);
  }
  return accepted;
}
