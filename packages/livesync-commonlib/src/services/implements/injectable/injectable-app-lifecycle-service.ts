import { AppLifecycleService } from "@lib/services/base/app-lifecycle-service";
import type { IAppLifecycleService } from "@lib/services/base/i-service";
import type { ServiceContext } from "@lib/services/base/service-base";
import { handlers } from "@lib/services/lib/handler-utils";

export abstract class AppLifecycleServiceBase<T extends ServiceContext> extends AppLifecycleService<T> {
  askRestart = handlers<IAppLifecycleService>().binder("askRestart");
  scheduleRestart = handlers<IAppLifecycleService>().binder("scheduleRestart");
  isReloadingScheduled = handlers<IAppLifecycleService>().binder("isReloadingScheduled");
}

export abstract class InjectableAppLifecycleService<T extends ServiceContext = ServiceContext>
  extends AppLifecycleServiceBase<T>
  implements IAppLifecycleService
{
  performRestart = handlers<IAppLifecycleService>().binder("performRestart");
}
