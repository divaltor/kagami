import type { Confirm } from "@lib/interfaces/confirm";
import { EVENT_PLUGIN_UNLOADED } from "@lib/events/core-events";
import { UICommandRegistry } from "@lib/ui-commands";
import type { IAPIService, IUIService } from "@lib/services/base/i-service";

import { ServiceBase, type ServiceContext } from "@lib/services/base/service-base";

export type UIServiceDependencies = {
  APIService: IAPIService;
};

export abstract class UIService<T extends ServiceContext = ServiceContext>
  extends ServiceBase<T>
  implements IUIService
{
  readonly commands: UICommandRegistry;
  protected _APIService: IAPIService;

  constructor(context: T, dependents: UIServiceDependencies) {
    super(context);
    this.commands = new UICommandRegistry();
    this.context.events.once(EVENT_PLUGIN_UNLOADED, () => this.commands.dispose());
    this._APIService = dependents.APIService;
  }

  abstract promptCopyToClipboard(title: string, value: string): Promise<boolean>;

  showMarkdownDialog<T extends string[]>(
    title: string,
    contentMD: string,
    buttons: T,
    defaultAction?: (typeof buttons)[number],
  ): Promise<(typeof buttons)[number] | false> {
    return this._APIService.confirm.askSelectStringDialogue(contentMD, buttons, {
      title,
      defaultAction: defaultAction ?? buttons[0],
      timeout: 0,
    });
  }
  get confirm(): Confirm {
    return this._APIService.confirm;
  }
}
