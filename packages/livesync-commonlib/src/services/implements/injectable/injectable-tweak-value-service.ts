import type { ITweakValueService } from "@lib/services/base/i-service";
import type { ServiceContext } from "@lib/services/base/service-base";
import { TweakValueService } from "@lib/services/base/tweak-value-service";
import { handlers } from "@lib/services/lib/handler-utils";

export class InjectableTweakValueService<T extends ServiceContext> extends TweakValueService<T> {
  fetchRemotePreferred = handlers<ITweakValueService>().binder("fetchRemotePreferred");
  checkAndAskResolvingMismatched = handlers<ITweakValueService>().binder("checkAndAskResolvingMismatched");

  askResolvingMismatched = handlers<ITweakValueService>().binder("askResolvingMismatched");
  checkAndAskUseRemoteConfiguration = handlers<ITweakValueService>().binder("checkAndAskUseRemoteConfiguration");
  askUseRemoteConfiguration = handlers<ITweakValueService>().binder("askUseRemoteConfiguration");
}
