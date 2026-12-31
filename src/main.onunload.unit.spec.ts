import { beforeEach, describe, expect, it, vi } from "bun:test";
import { createOwnedResource } from "octagonal-wheels/resource";
import { LOG_LEVEL_URGENT } from "octagonal-wheels/common/logger";
import { bindableFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/handler-utils";

const unusedStartupDependencies: readonly [string, readonly string[]][] = [
  ["@/service-modules/replication/create-replicate-result-processor", ["createReplicateResultProcessor"]],
  ["./service-features/replication/reflection-recovery-review", ["useReflectionRecoveryReview"]],
  ["./features/livesync-commands.ts", ["LiveSyncCommands"]],
  ["./features/hidden-file-sync/cmd-hidden-file-sync.ts", ["HiddenFileSync"]],
  ["./features/config-sync/cmd-config-sync.ts", ["ConfigSync"]],
  ["./modules/features/module-log.ts", ["ModuleLog"]],
  ["./modules/essential-obsidian/module-obsidian-events.ts", ["ModuleObsidianEvents"]],
  ["./modules/features/module-obsidian-setting-tab.ts", ["ModuleObsidianSettingDialogue"]],
  ["./service-features/use-document-history", ["useDocumentHistory"]],
  ["./modules/features/module-global-history.ts", ["ModuleObsidianGlobalHistory"]],
  ["./features/local-database-mainte/cmd-local-database-mainte.ts", ["LocalDatabaseMaintenance"]],
  ["./modules/services/obsidian-service-hub.ts", ["ObsidianServiceHub"]],
  ["@vrtmrz/livesync-commonlib/compat/service-modules/rebuilder", ["ServiceRebuilder"]],
  ["@/service-modules/database-file-access.ts", ["ServiceDatabaseFileAccess"]],
  ["@/service-modules/service-file-access-impl.ts", ["ServiceFileAccessObsidian"]],
  ["@vrtmrz/livesync-commonlib/compat/managers/storage-processing-manager", ["StorageAccessManager"]],
  ["./service-modules/file-handler.ts", ["ServiceFileHandler"]],
  ["./service-modules/file-access-obsidian.ts", ["FileAccessObsidian"]],
  ["./managers/storage-event-manager-obsidian.ts", ["StorageEventManagerObsidian"]],
  ["@vrtmrz/livesync-commonlib/compat/mock-and-interop/wrapper", ["setNoticeClass"]],
  ["./livesync-base-core.ts", ["LiveSyncBaseCore"]],
  ["./modules/features/module-obsidian-setting-as-markdown.ts", ["ModuleObsidianSettingsAsMarkdown"]],
  ["./modules/features/setup-manager.ts", ["SetupManager"]],
  ["@vrtmrz/livesync-commonlib/compat/service-features/offline-scanner", ["useOfflineScanner"]],
  ["@vrtmrz/livesync-commonlib/compat/service-features/remote-config", ["useRemoteConfiguration"]],
  ["@vrtmrz/livesync-commonlib/compat/service-features/check-remote-size", ["useCheckRemoteSize"]],
  ["./service-features/red-flag.ts", ["useRedFlagFeatures"]],
  ["./service-features/setup-obsidian/setup-protocol.ts", ["useSetupProtocolFeature"]],
  ["@/service-features/setup-obsidian/qr-code", ["useSetupQRCodeFeature"]],
  ["@/service-features/setup-obsidian/setup-uri", ["useSetupURIFeature"]],
  [
    "./service-features/setup-obsidian/setup-manager-handlers.ts",
    ["showOnboardingInvitation", "useSetupManagerHandlersFeature"],
  ],
  ["./service-features/database-connection-recovery.ts", ["useDatabaseConnectionRecovery"]],
  ["./service-features/compatibility-review.ts", ["useCompatibilityReview"]],
  ["./service-features/compatibility-review-obsidian.ts", ["createObsidianCompatibilityReviewUi"]],
  ["./service-modules/file-reflection-provenance.ts", ["createFileReflectionProvenance"]],
  ["./service-features/interactive-conflict-resolution", ["useInteractiveConflictResolutionFeature"]],
  ["./modules/features/interactive-conflict-resolving/conflict-resolve-modal.ts", ["ConflictResolveModal"]],
  ["./service-features/obsidian-replication-ribbon.ts", ["useObsidianReplicationRibbonFeature"]],
  ["./service-features/sync-guard", ["useSyncGuardFeature"]],
  ["./service-features/sync-guard/sync-guard-overlay", ["SyncGuardOverlay"]],
  ["./service-features/startup-lifecycle", ["useStartupLifecycleFeature"]],
  ["./service-features/use-joined-devices", ["useJoinedDevicesFeature"]],
  ["./service-features/use-database-diagnostics", ["useDatabaseDiagnosticsFeature"]],
];

beforeEach(() => {
  vi.resetModules();
  const getLanguage = () => "en";
  vi.doMock("./deps", () => ({ Plugin: class {}, Notice: class {}, getLanguage }));
  // The translation module reads the language as soon as it is imported.
  vi.doMock("@vrtmrz/livesync-commonlib/compat/common/core-env-functions", () => ({
    getLanguage,
    setGetLanguage: vi.fn(),
  }));
  for (const [specifier, names] of unusedStartupDependencies) {
    vi.doMock(specifier, () => Object.fromEntries(names.map((name) => [name, vi.fn()])));
  }
});

describe("Obsidian plug-in unload logging", () => {
  it.each(["complete", "fail"] as const)(
    "retains its log connection through shutdown and retires it afterwards: %s",
    async (outcome) => {
      const { default: LiveSyncPlugin } = await import("./main.ts");
      const events: string[] = [];
      const sink = vi.fn((message: unknown) => events.push(String(message)));
      const addLog = bindableFunction<(message: unknown, level?: number, key?: string) => void>("unload log");
      const unregister = addLog.setHandler(sink);
      const disposed = Promise.withResolvers<void>();
      const dispose = vi.fn(() => {
        unregister();
        events.push("disposed");
        disposed.resolve();
      });
      const logResource = createOwnedResource(sink, dispose);
      let finish!: () => void;
      let fail!: (reason: Error) => void;
      const shutdown = new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      const onUnload = vi.fn(() => shutdown);
      const core = {
        getModule: vi.fn(() => ({ logResource })),
        services: { API: { addLog }, control: { onUnload } },
      };

      expect(LiveSyncPlugin.prototype.onunload.call({ core } as never)).toBeUndefined();
      expect(onUnload).toHaveBeenCalledTimes(1);
      expect(dispose).not.toHaveBeenCalled();
      addLog("during shutdown");

      const failure = new Error("database close failed");
      if (outcome === "fail") {
        fail(failure);
      } else {
        finish();
      }
      await disposed.promise;
      expect(dispose).toHaveBeenCalledTimes(1);

      if (outcome === "fail") {
        const message = `Failed to unload Self-hosted LiveSync: ${String(failure)}`;
        expect(sink).toHaveBeenCalledWith(message, LOG_LEVEL_URGENT, "shutdown");
        expect(events).toEqual(["during shutdown", message, "disposed"]);
      } else {
        expect(events).toEqual(["during shutdown", "disposed"]);
      }
      expect(() => addLog("after shutdown")).toThrow("not assigned");
    },
  );
});
