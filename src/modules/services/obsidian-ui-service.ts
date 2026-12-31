import type { AppLifecycleService } from "@vrtmrz/livesync-commonlib/compat/services/base/app-lifecycle-service";
import type { ReplicatorService } from "@vrtmrz/livesync-commonlib/compat/services/base/replicator-service";
import { UIService } from "@vrtmrz/livesync-commonlib/compat/services/implements/base/ui-service";
import type { ObsidianServiceContext } from "@/modules/services/obsidian-service-context";
import { openCopyToClipboardModal } from "@/modules/services/livesync-ui/dialogues/copy-to-clipboard-modal";
import type {
  IAPIService,
  IConfigService,
  IControlService,
} from "@vrtmrz/livesync-commonlib/compat/services/base/i-service";

export type ObsidianUIServiceDependencies<T extends ObsidianServiceContext = ObsidianServiceContext> = {
  appLifecycle: AppLifecycleService<T>;
  config: IConfigService;
  replicator: ReplicatorService<T>;
  APIService: IAPIService;
  control: IControlService;
};

export class ObsidianUIService extends UIService<ObsidianServiceContext> {
  override promptCopyToClipboard(title: string, value: string): Promise<boolean> {
    return openCopyToClipboardModal(this.context.app, title, value);
  }

  constructor(context: ObsidianServiceContext, dependents: ObsidianUIServiceDependencies) {
    super(context, {
      APIService: dependents.APIService,
    });
  }
}
