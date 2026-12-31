import { DatabaseEventService } from "@lib/services/base/database-event-service";
import type { ServiceContext } from "@lib/services/base/service-base";

export class InjectableDatabaseEventService<T extends ServiceContext> extends DatabaseEventService<T> {
  // initialiseDatabase = handlers<IDatabaseEventService>().binder("initialiseDatabase");
}
