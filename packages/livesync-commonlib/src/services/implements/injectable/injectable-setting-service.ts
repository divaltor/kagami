import { EVENT_SETTING_SAVED } from "@lib/events/core-events";
import type { ServiceContext } from "@lib/services/base/service-base";
import { SettingService, type SettingServiceDependencies } from "@lib/services/base/setting-service";
import { EVENT_REQUEST_RELOAD_SETTING_TAB } from "@lib/events/core-events";

import type { ObsidianLiveSyncSettings } from "@lib/common/types";
import type { PersistedSettings } from "@lib/common/models/setting.policy";
import { handlers } from "@lib/services/lib/handler-utils";

export class InjectableSettingService<T extends ServiceContext> extends SettingService<T> {
  constructor(context: T, dependencies: SettingServiceDependencies) {
    super(context, dependencies);
    this.onSettingSaved.addHandler((settings) => {
      this.context.events.emitEvent(EVENT_SETTING_SAVED, settings);
      return Promise.resolve(true);
    });
    this.onSettingLoaded.addHandler((settings) => {
      this.context.events.emitEvent(EVENT_REQUEST_RELOAD_SETTING_TAB);
      return Promise.resolve(true);
    });
  }
  public saveData = handlers<{ saveData: (data: PersistedSettings) => Promise<void> }>().binder("saveData");
  public loadData = handlers<{ loadData: () => Promise<ObsidianLiveSyncSettings | undefined> }>().binder("loadData");
}
