import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/service-module";
import type { InjectableServiceHub } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/injectable-service-hub";
import { useTargetFilters } from "@vrtmrz/livesync-commonlib/compat/service-features/target-filter";
import { useRemoteConfigurationMigration } from "@vrtmrz/livesync-commonlib/compat/service-features/remote-config";
import { usePrepareDatabaseForUse } from "@vrtmrz/livesync-commonlib/compat/service-features/prepare-database-for-use";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/log-utils";
import { useBasicCommandsFeature } from "./basic-commands";
import type { BasicCommandsHost } from "./basic-commands";
import { useConflictResolutionFeature } from "./conflict-resolution";
import { useReplicationFeature } from "./replication";
import type { ReplicationFeatureHost } from "./replication";
import type { ReflectionRecoveryView } from "@/service-modules/replication/replicate-result-processor";
import { useReplicationScheduling } from "./replication-scheduling";
import type { ReplicationSchedulingViews } from "./replication-scheduling";

/** Focused feature views available while a host composes its own features and UI. */
export interface LiveSyncCoreFeatureViews extends ReplicationSchedulingViews {
  readonly reflectionRecovery: ReflectionRecoveryView;
}

export type HostFeatureInitialiser<TCore> = (core: TCore, views: LiveSyncCoreFeatureViews) => void;

type SharedFeatureHost = NecessaryServices<
  | "API"
  | "appLifecycle"
  | "conflict"
  | "control"
  | "database"
  | "databaseEvents"
  | "fileProcessing"
  | "path"
  | "replication"
  | "replicator"
  | "setting"
  | "vault",
  "databaseFileAccess" | "fileHandler" | "storageAccess",
  InjectableServiceHub
>;

/** Register shared features which precede host-specific composition. */
export function initialiseSharedCoreFeatures(host: SharedFeatureHost): ReplicationSchedulingViews {
  useConflictResolutionFeature({
    ...host,
    log: createInstanceLogFunction("SF:ConflictResolution", host.services.API),
  });
  useTargetFilters(host);
  usePrepareDatabaseForUse(host);
  useRemoteConfigurationMigration(host);
  return useReplicationScheduling(host);
}

/**
 * Prepare the views needed during host registration. Defer equal-priority handlers
 * until the host and its add-ons have registered successfully.
 */
export function prepareSharedFeatures(
  host: ReplicationFeatureHost & BasicCommandsHost,
  initialiseShared: () => ReplicationSchedulingViews,
) {
  const {
    API,
    appLifecycle,
    context,
    control,
    database,
    databaseEvents,
    fileProcessing,
    path,
    replication,
    replicator,
    setting,
    tweakValue,
    UI,
    vault,
  } = host.services;
  const { rebuilder, replicateResultProcessor, storageAccess } = host.serviceModules;
  const views: LiveSyncCoreFeatureViews = {
    ...initialiseShared(),
    reflectionRecovery: replicateResultProcessor.recovery,
  };
  return {
    views,
    registerAfterAddOns() {
      useReplicationFeature({
        services: {
          API,
          appLifecycle,
          context,
          database,
          databaseEvents,
          path,
          replication,
          replicator,
          setting,
          tweakValue,
          UI,
        },
        serviceModules: { rebuilder, replicateResultProcessor },
      });
      useBasicCommandsFeature({
        services: {
          API,
          appLifecycle,
          context,
          control,
          database,
          fileProcessing,
          path,
          replication,
          setting,
          UI,
          vault,
        },
        serviceModules: { storageAccess },
      });
    },
  };
}
