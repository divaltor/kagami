import { LOG_LEVEL_NOTICE, LOG_LEVEL_VERBOSE } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { LogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/log-utils";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/log-utils";
import type { SetupFeatureHost } from "@/service-features/setup-obsidian/types";
import { configURIBase } from "@/common/types";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/service-module";
import type { ObsidianServiceContext } from "@/modules/services/obsidian-service-context";
import { UserMode } from "@/modules/features/setup-manager";
import type { SetupManager } from "@/modules/features/setup-manager";
import { KAGAMI_SETUP_PROTOCOL, LEGACY_SETUP_PROTOCOL } from "./setup-uri-format";
import { isOfficialLiveSyncEnabled } from "./legacy-plugin-coexistence";

async function handleSetupProtocol(setupManager: SetupManager, conf: Record<string, string>) {
  if (conf.settings) {
    await setupManager.onUseSetupURI(UserMode.Unknown, `${configURIBase}${encodeURIComponent(conf.settings)}`);
  } else if (conf.settingsQR) {
    await setupManager.decodeQR(conf.settingsQR);
  }
}

export function registerSetupProtocolHandler(host: SetupFeatureHost, log: LogFunction, setupManager: SetupManager) {
  const handler = async (conf: Record<string, string>) => {
    await handleSetupProtocol(setupManager, conf);
  };
  const register = (action: string) => {
    try {
      host.services.API.registerProtocolHandler(action, handler);
    } catch (error) {
      log(
        `Failed to register protocol handler (${action}). This feature may not work in some environments.`,
        LOG_LEVEL_NOTICE,
      );
      log(error, LOG_LEVEL_VERBOSE);
    }
  };

  register(KAGAMI_SETUP_PROTOCOL);
  const app = (host.services.context as Partial<ObsidianServiceContext> | undefined)?.app;
  if (!isOfficialLiveSyncEnabled(app)) {
    register(LEGACY_SETUP_PROTOCOL);
  }
}

export function useSetupProtocolFeature(
  host: NecessaryServices<"API" | "UI" | "setting" | "appLifecycle", never>,
  setupManager: SetupManager,
) {
  const log = createInstanceLogFunction("SF:SetupProtocol", host.services.API);
  host.services.appLifecycle.onLoaded.addHandler(() => {
    registerSetupProtocolHandler(host, log, setupManager);
    return Promise.resolve(true);
  });
}
