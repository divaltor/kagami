import type { ITestService } from "@lib/services/base/i-service";
import type { ServiceContext } from "@lib/services/base/service-base";
import { TestService } from "@lib/services/base/test-service";
import { handlers } from "@lib/services/lib/handler-utils";

export class InjectableTestService<T extends ServiceContext> extends TestService<T> {
  addTestResult = handlers<ITestService>().binder("addTestResult");
}
