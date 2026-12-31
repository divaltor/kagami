import { UserMode } from "@/modules/features/setup-manager";
import type { SetupManager } from "@/modules/features/setup-manager";
import { EVENT_REQUEST_OPEN_SETUP_URI } from "@vrtmrz/livesync-commonlib/compat/events/core-events";
import { fireAndForget } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/service-module";
import type { ObsidianServiceContext } from "@/modules/services/obsidian-service-context";
import { LOG_LEVEL_NOTICE } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { $msg } from "@/common/translation";
import { isOfficialLiveSyncEnabled } from "./legacy-plugin-coexistence";

const ONBOARDING_NOTICE_DURATION_MS = 60_000;

export async function openOnboarding(setupManager: SetupManager) {
  return await setupManager.startOnBoarding();
}

export function showOnboardingInvitation(host: NecessaryServices<"UI", never>, setupManager: SetupManager): void {
  const message = `${$msg("Welcome to Self-hosted LiveSync")} ${$msg(
    "We will now guide you through a few questions to simplify the synchronisation setup.",
  )} {HERE}`;
  host.services.UI.confirm.askInPopup(
    "initial-onboarding",
    message,
    (anchor) => {
      anchor.href = "#";
      anchor.classList.add("sls-onboarding-invitation-action");
      anchor.textContent = $msg("Ui.SetupWizard.Invitation.Start");
      anchor.addEventListener("click", (event) => {
        event.preventDefault();
        fireAndForget(() => openOnboarding(setupManager));
      });
    },
    ONBOARDING_NOTICE_DURATION_MS,
  );
}

export async function openSetupURI(setupManager: SetupManager) {
  await setupManager.onUseSetupURI(UserMode.Unknown);
}

export function useSetupManagerHandlersFeature(
  host: NecessaryServices<"API" | "UI" | "setting" | "appLifecycle", never>,
  setupManager: SetupManager,
) {
  host.services.appLifecycle.onLoaded.addHandler(() => {
    host.services.API.addCommand({
      id: "livesync-opensetupuri",
      name: "Use the copied setup URI (Formerly Open setup URI)",
      callback: () => fireAndForget(openSetupURI(setupManager)),
    });
    host.services.context.events.onEvent(EVENT_REQUEST_OPEN_SETUP_URI, () =>
      fireAndForget(() => openSetupURI(setupManager)),
    );
    const app = (host.services.context as Partial<ObsidianServiceContext> | undefined)?.app;
    if (isOfficialLiveSyncEnabled(app)) {
      host.services.API.addLog(
        "Self-hosted LiveSync is still enabled in this vault. Disable it in Kagami settings to avoid sync conflicts.",
        LOG_LEVEL_NOTICE,
        "legacy-livesync-coexistence",
      );
    }
    return Promise.resolve(true);
  });
}
