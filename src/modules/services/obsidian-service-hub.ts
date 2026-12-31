import { InjectableServiceHub } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/injectable-service-hub";
import { compatGlobal } from "@vrtmrz/livesync-commonlib/compat/common/core-env-functions";
import { createWebStorageValueStore } from "@vrtmrz/value-store/web-storage";
import { ObsidianServiceContext } from "@/modules/services/obsidian-service-context";
import type { ServiceInstances } from "@vrtmrz/livesync-commonlib/compat/services/service-hub";
import type ObsidianLiveSyncPlugin from "@/main";
import {
  ObsidianConflictService,
  ObsidianFileProcessingService,
  ObsidianReplicationService,
  ObsidianReplicatorService,
  ObsidianRemoteService,
  ObsidianTweakValueService,
  ObsidianTestService,
  ObsidianDatabaseEventService,
  ObsidianKeyValueDBService,
  ObsidianControlService,
} from "./obsidian-services";
import { ObsidianSettingService } from "./obsidian-setting-service";
import { ObsidianDatabaseService } from "./obsidian-database-service";
import { ObsidianAPIService } from "./obsidian-api-service";
import { ObsidianAppLifecycleService } from "./obsidian-app-lifecycle-service";
import { ObsidianPathService } from "./obsidian-path-service";
import { ObsidianVaultService } from "./obsidian-vault-service";
import { ObsidianUIService } from "./obsidian-ui-service";
import { createScreenWakeLockManager } from "octagonal-wheels/browser/wakeLock";
import { PouchDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/pouchdb-browser";
import { OpenKeyValueDatabase } from "@/common/key-value-db";
import { ObsidianNoticeGroupManager } from "./obsidian-notice-groups";
import { KeyedNoticeManager } from "@vrtmrz/obsidian-plugin-kit/notice";
import { ObsidianPendingStorageEventStore } from "@/managers/obsidian-pending-storage-event-store";
import type { PendingStorageEventStore } from "@vrtmrz/livesync-commonlib/compat/managers/adapters";

// InjectableServiceHub

export class ObsidianServiceHub extends InjectableServiceHub<ObsidianServiceContext> {
  readonly pendingEventStore: PendingStorageEventStore;

  /** Keep the concrete activity owner available when composing Obsidian's service modules. */
  declare protected readonly _replicator: ObsidianReplicatorService;
  override get replicator(): ObsidianReplicatorService {
    return this._replicator;
  }

  constructor(plugin: ObsidianLiveSyncPlugin) {
    const notices = new KeyedNoticeManager();
    const noticeGroups = new ObsidianNoticeGroupManager();
    const context = new ObsidianServiceContext(plugin.app, plugin, plugin, notices, noticeGroups);

    const API = new ObsidianAPIService(context);
    const conflict = new ObsidianConflictService(context);
    const fileProcessing = new ObsidianFileProcessingService(context);

    const tweakValue = new ObsidianTweakValueService(context);

    const setting = new ObsidianSettingService(context, {
      APIService: API,
      deviceValues: createWebStorageValueStore(compatGlobal.localStorage, { prefix: "" }),
    });
    const appLifecycle = new ObsidianAppLifecycleService(context, {
      settingService: setting,
    });
    const remote = new ObsidianRemoteService(context, {
      pouchDB: PouchDB,
      APIService: API,
      appLifecycle,
      setting,
    });
    const vault = new ObsidianVaultService(context, {
      settingService: setting,
      APIService: API,
    });
    const test = new ObsidianTestService(context);
    const databaseEvents = new ObsidianDatabaseEventService(context);
    const path = new ObsidianPathService(context, {
      settingService: setting,
    });
    const screenWakeLock = createScreenWakeLockManager();
    appLifecycle.onUnload.addHandler(async () => {
      await screenWakeLock.dispose();
      notices.dispose();
      noticeGroups.dispose();
      return true;
    });
    const keyValueDB = new ObsidianKeyValueDBService(context, {
      openKeyValueDatabase: OpenKeyValueDatabase,
      appLifecycle,
      databaseEvents,
      vault,
    });
    const config = setting.config;
    const replicator = new ObsidianReplicatorService(context, {
      settingService: setting,
      appLifecycleService: appLifecycle,
      databaseEventService: databaseEvents,
      activityRunner: screenWakeLock,
      isMobile: () => API.isMobile(),
    });
    const database = new ObsidianDatabaseService(context, {
      pouchDB: PouchDB,
      path,
      vault,
      setting,
      API,
      databaseEvents,
      replicator,
    });
    const replication = new ObsidianReplicationService(context, {
      APIService: API,
      appLifecycleService: appLifecycle,
      replicatorService: replicator,
      settingService: setting,
      fileProcessingService: fileProcessing,
      databaseService: database,
    });

    const control = new ObsidianControlService(context, {
      appLifecycleService: appLifecycle,
      databaseService: database,
      fileProcessingService: fileProcessing,
      settingService: setting,
      APIService: API,
      replicatorService: replicator,
      databaseEventService: databaseEvents,
      replicationService: replication,
    });
    const ui = new ObsidianUIService(context, {
      appLifecycle,
      config,
      replicator,
      APIService: API,
      control,
    });
    // Using 'satisfies' to ensure all services are provided
    const serviceInstancesToInit = {
      appLifecycle,
      conflict,
      database,
      databaseEvents,
      fileProcessing,
      replication,
      replicator,
      remote,
      setting,
      tweakValue,
      vault,
      test,
      ui,
      path,
      API,
      config,
      keyValueDB,
      control,
    } satisfies Required<ServiceInstances<ObsidianServiceContext>>;

    super(context, serviceInstancesToInit);
    this.pendingEventStore = new ObsidianPendingStorageEventStore(() => keyValueDB.kvDB, API);
  }
}
