import { z } from "zod";
import { useReflectionRecoveryReview } from "./service-features/replication/reflection-recovery-review";
import type { ReplicationSchedulingViews } from "./service-features/replication-scheduling";
import { LOG_LEVEL_URGENT } from "octagonal-wheels/common/logger";
import { Notice, Plugin } from "./deps";
import type { App, PluginManifest } from "./deps";
import type { LiveSyncCommands } from "./features/livesync-commands.ts";
import { HiddenFileSync } from "./features/hidden-file-sync/cmd-hidden-file-sync.ts";
import { ConfigSync } from "./features/config-sync/cmd-config-sync.ts";

import { ModuleLog } from "./modules/features/module-log.ts";
import { withOwnedResource } from "octagonal-wheels/resource";
import { ModuleObsidianEvents } from "./modules/essential-obsidian/module-obsidian-events.ts";
import { ModuleObsidianSettingDialogue } from "./modules/features/module-obsidian-setting-tab.ts";
import { useDocumentHistory } from "./service-features/use-document-history";
import { ModuleObsidianGlobalHistory } from "./modules/features/module-global-history.ts";
import { LocalDatabaseMaintenance } from "./features/local-database-mainte/cmd-local-database-mainte.ts";
import { ObsidianServiceHub } from "./modules/services/obsidian-service-hub.ts";
import { ObsidianRebuilder } from "@/service-modules/obsidian-rebuilder.ts";
import { ServiceDatabaseFileAccess } from "@/service-modules/database-file-access.ts";
import { ServiceFileAccessObsidian } from "@/service-modules/service-file-access-impl.ts";
import { StorageAccessManager } from "@vrtmrz/livesync-commonlib/compat/managers/storage-processing-manager";
import { ServiceFileHandler } from "./service-modules/file-handler.ts";
import { FileAccessObsidian } from "./service-modules/file-access-obsidian.ts";
import { StorageEventManagerObsidian } from "./managers/storage-event-manager-obsidian.ts";
import { createReplicateResultProcessor } from "@/service-modules/replication/create-replicate-result-processor";
import type { ServiceModules } from "./types.ts";
import { setNoticeClass } from "@vrtmrz/livesync-commonlib/compat/mock-and-interop/wrapper";
import type { ObsidianServiceContext } from "@/modules/services/obsidian-service-context";
import { LiveSyncBaseCore } from "./livesync-base-core.ts";
import { ModuleObsidianSettingsAsMarkdown } from "./modules/features/module-obsidian-setting-as-markdown.ts";
import { SetupManager } from "./modules/features/setup-manager.ts";
import { useOfflineScanner } from "@vrtmrz/livesync-commonlib/compat/service-features/offline-scanner";
import { useRemoteConfiguration } from "@vrtmrz/livesync-commonlib/compat/service-features/remote-config";
import { useCheckRemoteSize } from "@vrtmrz/livesync-commonlib/compat/service-features/check-remote-size";
import { useRedFlagFeatures } from "./service-features/red-flag.ts";
import { useSetupProtocolFeature } from "./service-features/setup-obsidian/setup-protocol.ts";
import { useSetupQRCodeFeature } from "@/service-features/setup-obsidian/qr-code";
import { useSetupURIFeature } from "@/service-features/setup-obsidian/setup-uri";
import {
  showOnboardingInvitation,
  useSetupManagerHandlersFeature,
} from "./service-features/setup-obsidian/setup-manager-handlers.ts";
import { useCompatibilityReview } from "./service-features/compatibility-review.ts";
import { createObsidianCompatibilityReviewUi } from "./service-features/compatibility-review-obsidian.ts";
import { createFileReflectionProvenance } from "./service-modules/file-reflection-provenance.ts";
import { useInteractiveConflictResolutionFeature } from "./service-features/interactive-conflict-resolution";
import { createConflictResolveDialogueFactory } from "./modules/features/interactive-conflict-resolving/conflict-resolve-modal.ts";
import { useObsidianReplicationRibbonFeature } from "./service-features/obsidian-replication-ribbon.ts";
import { useSyncGuardFeature } from "./service-features/sync-guard";
import { SyncGuardOverlay } from "./service-features/sync-guard/sync-guard-overlay";
import { useStartupLifecycleFeature } from "./service-features/startup-lifecycle";
import { registerObsidianDatabaseOpen } from "./service-features/obsidian-startup-database";
import { useJoinedDevicesFeature } from "./service-features/use-joined-devices";
import { useDatabaseDiagnosticsFeature } from "./service-features/use-database-diagnostics";
import { useDatabaseConnectionRecovery } from "./service-features/database-connection-recovery";
import { useLocalDatabaseIdentityFeature } from "./service-features/local-database-identity";

z.config({ jitless: true });

export type LiveSyncCore = LiveSyncBaseCore<ObsidianServiceContext, LiveSyncCommands>;
export default class ObsidianLiveSyncPlugin extends Plugin {
  core: LiveSyncCore;
  #readPendingContinuousStart?: ReplicationSchedulingViews["readPendingContinuousStart"];

  /** Network failure awaiting a CouchDB LiveSync start in this Vault, if any. */
  get pendingContinuousStart() {
    return this.#readPendingContinuousStart?.();
  }

  /**
   * Initialise service modules.
   */
  private initialiseServiceModules(
    core: LiveSyncBaseCore<ObsidianServiceContext, LiveSyncCommands>,
    services: ObsidianServiceHub,
  ): ServiceModules {
    const storageAccessManager = new StorageAccessManager();
    // If we want to implement to the other platform, implement ObsidianXXXXXService.
    const vaultAccess = new FileAccessObsidian(this.app, {
      storageAccessManager,
      vaultService: services.vault,
      settingService: services.setting,
      APIService: services.API,
      pathService: services.path,
    });
    services.appLifecycle.onUnload.addHandler(() => {
      vaultAccess.dispose();
      return Promise.resolve(true);
    });
    const storageEventManager = new StorageEventManagerObsidian(this, core, {
      pendingEventStore: services.pendingEventStore,
      fileProcessing: services.fileProcessing,
      setting: services.setting,
      vaultService: services.vault,
      storageAccessManager,
      APIService: services.API,
    });
    useDatabaseConnectionRecovery(core, storageEventManager, () => services.context.isHostActive());
    const storageAccess = new ServiceFileAccessObsidian({
      API: services.API,
      setting: services.setting,
      fileProcessing: services.fileProcessing,
      vault: services.vault,
      appLifecycle: services.appLifecycle,
      storageEventManager,
      storageAccessManager,
      vaultAccess,
    });

    const databaseFileAccess = new ServiceDatabaseFileAccess({
      events: services.context.events,
      API: services.API,
      database: services.database,
      path: services.path,
      storageAccess,
      vault: services.vault,
    });

    const provenance = createFileReflectionProvenance(services.keyValueDB, true);
    const fileHandler = new ServiceFileHandler({
      events: services.context.events,
      API: services.API,
      databaseFileAccess,
      conflict: services.conflict,
      setting: services.setting,
      fileProcessing: services.fileProcessing,
      vault: services.vault,
      path: services.path,
      replication: services.replication,
      storageAccess,
      fileReflectionProvenance: provenance,
    });
    const { context, API, appLifecycle, vault, database, path, UI } = services;
    useDocumentHistory({
      app: this.app,
      services: { context, API, appLifecycle, vault, database, path, UI },
      serviceModules: { databaseFileAccess, fileHandler, storageAccess, vaultAccess },
    });
    const rebuilder = new ObsidianRebuilder({
      path: services.path,
      events: services.context.events,
      API: services.API,
      database: services.database,
      appLifecycle: services.appLifecycle,
      setting: services.setting,
      remote: services.remote,
      databaseEvents: services.databaseEvents,
      replication: services.replication,
      replicator: services.replicator,
      UI: services.UI,
      vault: services.vault,
      fileHandler,
      fileProcessing: services.fileProcessing,
      storageAccess,
      control: services.control,
    });
    const replicateResultProcessor = createReplicateResultProcessor(
      { services, serviceModules: { fileHandler, storageAccess } },
      services.replicator.runBoundedLocalApplicationActivity.bind(services.replicator),
    );
    return {
      replicateResultProcessor,
      rebuilder,
      fileHandler,
      databaseFileAccess,
      storageAccess,
    };
  }

  /**
   * @obsolete Use services.setting.saveSettingData instead. Save the settings to the disk. This is usually called after changing the settings in the code, to persist the changes.
   */
  async saveSettings() {
    await this.core.services.setting.saveSettingData();
  }

  constructor(app: App, manifest: PluginManifest) {
    super(app, manifest);
    // Maybe no more need to setNoticeClass, but for safety, set it in the constructor of the main plugin class.
    // TODO: remove this.
    setNoticeClass(Notice);

    const serviceHub = new ObsidianServiceHub(this);

    this.core = new LiveSyncBaseCore(
      serviceHub,
      (core) => this.initialiseServiceModules(core, serviceHub),
      (core) => {
        const extraModules = [
          new ModuleObsidianEvents(this, core),
          new ModuleObsidianSettingDialogue(this, core),
          new ModuleObsidianSettingsAsMarkdown(core),
          new ModuleLog(this, core),
          new ModuleObsidianGlobalHistory(this, core),
          new SetupManager(core), // this should be moved to core?
        ];
        return extraModules;
      },
      (core) => {
        const addOns = [new ConfigSync(core), new HiddenFileSync(core), new LocalDatabaseMaintenance(core)];
        return addOns;
      },
      (core, coreFeatureViews) => {
        this.#readPendingContinuousStart = coreFeatureViews.readPendingContinuousStart;
        useReflectionRecoveryReview(core, coreFeatureViews.reflectionRecovery, serviceHub.context.noticeGroups);
        const setupManager = core.getModule(SetupManager);
        useObsidianReplicationRibbonFeature(core);
        useSyncGuardFeature(core, (onBypass) => new SyncGuardOverlay(this.app.workspace.containerEl, onBypass));
        useDatabaseDiagnosticsFeature(core);
        useJoinedDevicesFeature(core, serviceHub.context.noticeGroups);
        const { context, API, appLifecycle, database, path, UI, conflict, replication, vault, setting } = serviceHub;
        useRemoteConfiguration(core);

        useSetupProtocolFeature(core, setupManager);
        useSetupQRCodeFeature(core);
        useSetupURIFeature(core);
        useSetupManagerHandlersFeature(core, setupManager);
        useOfflineScanner(core);
        useRedFlagFeatures(core);
        useLocalDatabaseIdentityFeature(core);
        registerObsidianDatabaseOpen(core);
        useCheckRemoteSize(core);
        useInteractiveConflictResolutionFeature(
          {
            services: {
              context,
              API,
              appLifecycle,
              database,
              path,
              UI,
              conflict,
              replication,
              vault,
              setting,
            },
            serviceModules: { databaseFileAccess: core.serviceModules.databaseFileAccess },
          },
          createConflictResolveDialogueFactory(this.app, setting),
        );
        const compatibilityReview = useCompatibilityReview(core, createObsidianCompatibilityReviewUi(core.confirm));
        useStartupLifecycleFeature(core, {
          inviteToOnboarding: () => showOnboardingInvitation(core, setupManager),
          waitForCompatibilityReview: () => compatibilityReview.openReview(),
        });
      },
    );
  }

  private async _startUp() {
    if (!(await this.core.services.control.onLoad())) return;
    const onReady = this.core.services.control.onReady.bind(this.core.services.control);
    this.app.workspace.onLayoutReady(onReady);
  }
  override onload() {
    void this._startUp();
  }
  override onunload(): void {
    void withOwnedResource(this.core.getModule(ModuleLog).logResource, () =>
      this.core.services.control.onUnload().catch((error) => {
        this.core.services.API.addLog(
          `Failed to unload Self-hosted LiveSync: ${String(error)}`,
          LOG_LEVEL_URGENT,
          "shutdown",
        );
      }),
    );
  }
}
