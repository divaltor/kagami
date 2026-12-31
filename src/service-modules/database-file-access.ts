import type { DatabaseFileAccess } from "@vrtmrz/livesync-commonlib/compat/interfaces/database-file-access";
import { ServiceDatabaseFileAccessBase } from "@vrtmrz/livesync-commonlib/compat/service-modules/service-database-file-access-base";

// markChangesAreSame uses persistent data implicitly, we should refactor it too.
// For now, to make the refactoring done once, we just use them directly.
// Hence it remains in the plug-in rather than Commonlib. (markChangesAreSame is using indexedDB).
// Refactored, now migrating...
export class ServiceDatabaseFileAccess extends ServiceDatabaseFileAccessBase implements DatabaseFileAccess {}
