import type { IConfigService } from "@lib/services/base/i-service";
import { type ServiceInstances } from "@lib/services/service-hub.ts";
import type { UIService } from "@lib/services/implements/base/ui-service.ts";
import type { ServiceContext } from "@lib/services/base/service-base.ts";

import type { InjectableAPIService } from "./injectable-api-service";
import type { InjectableDatabaseEventService } from "./injectable-database-event-service";
import type { InjectableReplicatorService } from "./injectable-replicator-service";
import type { InjectableFileProcessingService } from "./injectable-file-processing-service";
import type { InjectableReplicationService } from "./injectable-replication-service";
import type { InjectableRemoteService } from "./injectable-remote-service";
import type { InjectableConflictService } from "./injectable-conflict-service";
import type { AppLifecycleServiceBase } from "./injectable-app-lifecycle-service";
import type { InjectableTweakValueService } from "./injectable-tweak-value-service";
import type { InjectableVaultService } from "./injectable-vault-service";
import type { InjectableTestService } from "./injectable-test-service";
import type { PathService } from "@lib/services/base/path-service";
import type { DatabaseService } from "@lib/services/base/database-service.ts";
import type { SettingService } from "@lib/services/base/setting-service";

export type InjectableServiceInstances<T extends ServiceContext> = ServiceInstances<T> & {
  API?: InjectableAPIService<T>;
  path?: PathService<T>;
  database?: DatabaseService<T>;
  databaseEvents?: InjectableDatabaseEventService<T>;
  replicator?: InjectableReplicatorService<T>;
  fileProcessing?: InjectableFileProcessingService<T>;
  replication?: InjectableReplicationService<T>;
  remote?: InjectableRemoteService<T>;
  conflict?: InjectableConflictService<T>;
  appLifecycle?: AppLifecycleServiceBase<T>;
  setting?: SettingService<T>;
  tweakValue?: InjectableTweakValueService<T>;
  vault?: InjectableVaultService<T>;
  test?: InjectableTestService<T>;
  ui?: UIService<T>;
  config?: IConfigService;
};
