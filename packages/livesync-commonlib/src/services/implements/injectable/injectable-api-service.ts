import { APIService } from "@lib/services/base/api-service";
import type { IAPIService } from "@lib/services/base/i-service";
import type { ServiceContext } from "@lib/services/base/service-base";
import { handlers } from "@lib/services/lib/handler-utils";

export abstract class InjectableAPIService<T extends ServiceContext> extends APIService<T> {
  addLog = handlers<IAPIService>().binder("addLog");
  // isLastPostFailedDueToPayloadSize = handlers<IAPIService>().binder("isLastPostFailedDueToPayloadSize");

  override getPlatform(): string {
    return "unknown";
  }
  override getCrypto(): Crypto {
    if (typeof crypto !== "undefined") {
      return crypto;
    }
    throw new Error("Crypto API is not available in this environment.");
  }
}
