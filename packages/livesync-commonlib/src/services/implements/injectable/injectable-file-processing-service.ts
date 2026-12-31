import { FileProcessingService } from "@lib/services/base/file-processing-service";
import type { ServiceContext } from "@lib/services/base/service-base";

export class InjectableFileProcessingService<T extends ServiceContext> extends FileProcessingService<T> {}
