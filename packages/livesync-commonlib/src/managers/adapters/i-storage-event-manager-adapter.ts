import type { IStorageEventTypeGuardAdapter } from "./i-storage-event-type-guard-adapter";
import type { IStorageEventPersistenceAdapter, PendingStorageEventStore } from "./i-storage-event-persistence-adapter";
import type { IStorageEventWatchAdapter } from "./i-storage-event-watch-adapter";
import type { IStorageEventStatusAdapter } from "./i-storage-event-status-adapter";
import type { IStorageEventConverterAdapter } from "./i-storage-event-converter-adapter";

/**
 * Composite adapter interface for StorageEventManager
 *
 * @template TFile - Platform-specific file type
 * @template TFolder - Platform-specific folder type
 */
export interface IStorageEventManagerAdapter<TFile, TFolder> {
  readonly typeGuard: IStorageEventTypeGuardAdapter<TFile, TFolder>;
  readonly persistence: IStorageEventPersistenceAdapter;
  /** Select the ordered store when the host can persist separate event buffers. */
  readonly pendingEventStore?: PendingStorageEventStore;
  readonly watch: IStorageEventWatchAdapter<TFile, unknown>;
  readonly status: IStorageEventStatusAdapter;
  readonly converter: IStorageEventConverterAdapter<TFile>;
}
