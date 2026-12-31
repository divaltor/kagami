import { ConnectionStringParser } from "@vrtmrz/livesync-commonlib/compat/common/connection-string";
import { REMOTE_COUCHDB } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";

const retiredConnectionKeys = new Set([
  "accessKey",
  "secretKey",
  "endpoint",
  "region",
  "bucket",
  "bucketPrefix",
  "bucketCustomHeaders",
  "forcePathStyle",
  "useCustomRequestHandler",
]);

/** Omit retired connection data when exporting settings from the shared settings model. */
export function omitUnsupportedRemoteSettings(settings: Partial<ObsidianLiveSyncSettings>): void {
  for (const key of Object.keys(settings) as (keyof ObsidianLiveSyncSettings)[]) {
    if (key.startsWith("P2P_") || retiredConnectionKeys.has(key)) delete settings[key];
  }
  if (settings.remoteConfigurations) {
    settings.remoteConfigurations = Object.fromEntries(
      Object.entries(settings.remoteConfigurations).filter(([, profile]) => {
        if (profile.isEncrypted) return true;
        try {
          return ConnectionStringParser.parse(profile.uri).type === "couchdb";
        } catch {
          return false;
        }
      }),
    );
    if (!settings.remoteConfigurations[settings.activeConfigurationId ?? ""]) {
      delete settings.activeConfigurationId;
    }
  }
}

/** Reject unsupported connections before accepting imported settings. */
export function assertCouchDBSettings(settings: Partial<ObsidianLiveSyncSettings>): void {
  if (settings.remoteType !== undefined && settings.remoteType !== REMOTE_COUCHDB) {
    throw new Error("Only CouchDB connections are supported.");
  }
  for (const profile of Object.values(settings.remoteConfigurations ?? {})) {
    if (profile.isEncrypted) continue;
    if (ConnectionStringParser.parse(profile.uri).type !== "couchdb") {
      throw new Error("Only CouchDB connections are supported.");
    }
  }
}
