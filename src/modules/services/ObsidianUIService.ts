import type { AppLifecycleService } from "@vrtmrz/livesync-commonlib/compat/services/base/AppLifecycleService";
import type { ReplicatorService } from "@vrtmrz/livesync-commonlib/compat/services/base/ReplicatorService";
import { UIService } from "@vrtmrz/livesync-commonlib/compat/services/implements/base/UIService";
// Type-only: the runtime `SvelteDialog` module imports `svelte`, which this plug-in does not ship.
import type { SvelteDialogManager } from "@vrtmrz/livesync-commonlib/compat/services/implements/base/SvelteDialog";
import type { ObsidianServiceContext } from "@/modules/services/ObsidianServiceContext";
import { openCopyToClipboardModal } from "@/modules/services/LiveSyncUI/dialogues/CopyToClipboardModal";
import type {
  IAPIService,
  IConfigService,
  IControlService,
} from "@vrtmrz/livesync-commonlib/compat/services/base/IService";

export type ObsidianUIServiceDependencies<T extends ObsidianServiceContext = ObsidianServiceContext> = {
  appLifecycle: AppLifecycleService<T>;
  config: IConfigService;
  replicator: ReplicatorService<T>;
  APIService: IAPIService;
  control: IControlService;
};

const rejectSvelteDialog = (): Promise<never> =>
  Promise.reject(new Error("Svelte dialogues have been removed; open native Obsidian modals directly."));

const nativeOnlyDialogManager: SvelteDialogManager<ObsidianServiceContext> = {
  open: rejectSvelteDialog,
  openWithExplicitCancel: rejectSvelteDialog,
};

export class ObsidianUIService extends UIService<ObsidianServiceContext> {
  // The base class only reads this from promptCopyToClipboard, which is overridden below.
  override get dialogToCopy(): never {
    throw new Error("ObsidianUIService copies through CopyToClipboardModal");
  }

  override promptCopyToClipboard(title: string, value: string): Promise<boolean> {
    return openCopyToClipboardModal(this.context.app, title, value);
  }

  constructor(context: ObsidianServiceContext, dependents: ObsidianUIServiceDependencies) {
    super(context, {
      dialogManager: nativeOnlyDialogManager,
      APIService: dependents.APIService,
    });
  }
}
