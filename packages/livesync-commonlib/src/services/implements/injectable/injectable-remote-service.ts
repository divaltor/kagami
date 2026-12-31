import { RemoteService } from "@lib/services/base/remote-service";
import type { ServiceContext } from "@lib/services/base/service-base";

export class InjectableRemoteService<T extends ServiceContext> extends RemoteService<T> {
  // connect = handlers<IRemoteService>().binder("connect");
}
