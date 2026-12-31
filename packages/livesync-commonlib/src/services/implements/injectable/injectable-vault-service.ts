import { isValidFilenameInWidows } from "@lib/string-and-binary/path";
import type { IVaultService } from "@lib/services/base/i-service";
import type { ServiceContext } from "@lib/services/base/service-base";
import { VaultService } from "@lib/services/base/vault-service";
import { handlers } from "@lib/services/lib/handler-utils";

export abstract class InjectableVaultService<T extends ServiceContext> extends VaultService<T> {
  // scanVault = handlers<IVaultService>().binder("scanVault");
  // isIgnoredByIgnoreFile = handlers<IVaultService>().binder("isIgnoredByIgnoreFile");
  // isTargetFile = handlers<IVaultService>().bailFirstFailure("isTargetFile");
  // markFileListPossiblyChanged = handlers<IVaultService>().binder("markFileListPossiblyChanged");
}

export class InjectableVaultServiceCompat<T extends ServiceContext> extends InjectableVaultService<T> {
  isStorageInsensitive = handlers<IVaultService>().binder("isStorageInsensitive");
  getActiveFilePath = handlers<IVaultService>().binder("getActiveFilePath");
  override isValidPath(path: string): boolean {
    // Most strict rule.
    return isValidFilenameInWidows(path);
  }
}
