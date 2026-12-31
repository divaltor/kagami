import { ReplicationService } from "@lib/services/base/replication-service";
import type { ServiceContext } from "@lib/services/base/service-base";

export class InjectableReplicationService<T extends ServiceContext> extends ReplicationService<T> {}
