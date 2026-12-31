import { ServiceFileAccessBase } from "@vrtmrz/livesync-commonlib/compat/service-modules/service-file-access-base";
import type { ObsidianFileSystemAdapter } from "./file-system-adapters/obsidian-file-system-adapter";

// For now, this is just a re-export of ServiceFileAccess with the Obsidian-specific adapter type.
export class ServiceFileAccessObsidian extends ServiceFileAccessBase<ObsidianFileSystemAdapter> {}
