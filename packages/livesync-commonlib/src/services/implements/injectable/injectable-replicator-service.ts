import { ReplicatorService } from "@lib/services/base/replicator-service";
import type { ServiceContext } from "@lib/services/base/service-base";

// TODO: Remove this layer.
export class InjectableReplicatorService<T extends ServiceContext> extends ReplicatorService<T> {
  // getActiveReplicator = handlers<IReplicatorService>().binder("getActiveReplicator");
}
