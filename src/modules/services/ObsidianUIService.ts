import type { IConfigService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import type { AppLifecycleService } from "@vrtmrz/livesync-commonlib/compat/services/base/AppLifecycleService";
import type { ReplicatorService } from "@vrtmrz/livesync-commonlib/compat/services/base/ReplicatorService";
import { UIService } from "@vrtmrz/livesync-commonlib/compat/services/implements/base/UIService";
import {
  SvelteDialogManagerBase,
  type ComponentHasResult,
} from "@vrtmrz/livesync-commonlib/compat/services/implements/base/SvelteDialog";
import { ObsidianServiceContext } from "@/modules/services/ObsidianServiceContext";
import { openCopyToClipboardModal } from "@/modules/services/LiveSyncUI/dialogues/CopyToClipboardModal";
import type { IAPIService, IControlService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";

export type ObsidianUIServiceDependencies<T extends ObsidianServiceContext = ObsidianServiceContext> = {
  appLifecycle: AppLifecycleService<T>;
  config: IConfigService;
  replicator: ReplicatorService<T>;
  APIService: IAPIService;
  control: IControlService;
};

class NativeOnlyDialogManager<T extends ObsidianServiceContext> extends SvelteDialogManagerBase<T> {
  override openSvelteDialog<TT, TU>(
    _component: ComponentHasResult<TT, TU>,
    _initialData?: TU,
  ): Promise<TT | undefined> {
    return Promise.reject(new Error("Svelte dialogues have been removed; open native Obsidian modals directly."));
  }
}

export class ObsidianUIService extends UIService<ObsidianServiceContext> {
  // The base class only reads this from promptCopyToClipboard, which is overridden below.
  override get dialogToCopy(): never {
    throw new Error("ObsidianUIService copies through CopyToClipboardModal");
  }

  override promptCopyToClipboard(title: string, value: string): Promise<boolean> {
    return openCopyToClipboardModal(this.context.app, title, value);
  }

  constructor(context: ObsidianServiceContext, dependents: ObsidianUIServiceDependencies<ObsidianServiceContext>) {
    const obsidianConfirm = dependents.APIService.confirm;
    const dialogManager = new NativeOnlyDialogManager<ObsidianServiceContext>(context, {
      appLifecycle: dependents.appLifecycle,
      config: dependents.config,
      replicator: dependents.replicator,
      confirm: obsidianConfirm,
      control: dependents.control,
    });
    super(context, {
      dialogManager,
      APIService: dependents.APIService,
    });
  }
}
