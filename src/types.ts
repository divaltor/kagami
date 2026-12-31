import type { ServiceModules as CommonServiceModules } from "@vrtmrz/livesync-commonlib/compat/interfaces/service-module";
import type { IServiceHub } from "@vrtmrz/livesync-commonlib/compat/services/base/i-service";
import type { ReplicateResultProcessor } from "./service-modules/replication/replicate-result-processor";

/** Hosts which apply received changes own one processor alongside their file operations. */
export interface ServiceModules extends CommonServiceModules {
  readonly replicateResultProcessor: ReplicateResultProcessor;
}

export interface LiveSyncHost {
  services: IServiceHub;
  serviceModules: ServiceModules;
}
