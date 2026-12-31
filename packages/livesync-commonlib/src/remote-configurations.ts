/**
 * Focused public primitives for storing and selecting multiple remote connection profiles.
 *
 * The compatibility fields remain available to existing hosts, but new profile-management code
 * should use this entry point instead of importing the wider service feature module.
 */
export {
  activateP2PRemoteConfiguration,
  activateRemoteConfiguration,
  createRemoteConfigurationId,
  suggestRemoteConfigurationName,
  upsertRemoteConfigurationInPlace,
} from "@lib/service-features/remote-config";
export type {
  SerializableRemoteConfigurationType,
  UpsertRemoteConfigurationOptions,
} from "@lib/service-features/remote-config";
export type { RemoteConfiguration } from "@lib/common/models/setting.type";
