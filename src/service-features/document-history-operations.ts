import type { FileAccessObsidian } from "@/service-modules/file-access-obsidian";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/service-module";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/livesync-local-db";
import { isValidPath } from "@/common/utils";
import type {
  DocumentID,
  FilePath,
  FilePathWithPrefix,
  LoadedEntry,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { readHistoryBranches } from "@/modules/features/document-history/document-history-branches";
import { hasHistoryContent, restoreDocumentHistoryRevision } from "./document-history-restoration";
import { applyHistoryLeaf } from "./document-history-state";
import type { HistorySelection } from "./document-history-state";
import { saveHistoryCopy } from "./document-history-copy";
import type { ChooseCopyName } from "./document-history-copy";

type HistoryChanges = LiveSyncLocalDB["managers"]["changeManager"];

/** Subscribe to database changes for this open file. The caller releases the subscription on close. */
function subscribeToDocumentChanges(changes: HistoryChanges, id: DocumentID, onChange: () => void) {
  const onDatabaseChange = (change: { id: string }) => {
    if (change.id === id) onChange();
  };
  changes.addCallback(onDatabaseChange);
  // ChangeManager holds weak references. The dialogue retains this callback until it closes.
  return () => changes.removeCallback(onDatabaseChange);
}

export type HistoryHost = NecessaryServices<
  "database" | "path" | "UI" | "vault",
  "databaseFileAccess" | "fileHandler" | "storageAccess"
> & {
  serviceModules: { vaultAccess: FileAccessObsidian };
};

/** Bind the dialogue actions to the original file identity and its local database services. */
export function createDocumentHistoryOperations(host: HistoryHost, file: FilePathWithPrefix, id: DocumentID) {
  const { services } = host;
  return {
    branches: () => readHistoryBranches(services.database.localDatabase, id),
    read: async (rev: string) => {
      const entry = await services.database.localDatabase.getDBEntry(file, { rev }, false, false, true);
      return hasHistoryContent(entry) ? entry : (false as const);
    },
    readMeta: (rev: string) => services.database.localDatabase.getDBEntryMeta(file, { rev }, true),
    onFileChanged: (onChange: () => void) =>
      subscribeToDocumentChanges(services.database.localDatabase.managers.changeManager, id, onChange),
    saveCopy: (doc: LoadedEntry, chooseName: ChooseCopyName) => saveHistoryCopy(doc, host, chooseName),
    confirm: (message: string) => services.UI.confirm.askYesNoDialog(message, { defaultOption: "No" }),
    applyLeaf: (selection: HistorySelection, confirm: (target: FilePath) => Promise<boolean>) =>
      applyHistoryLeaf(host, file, selection, confirm),
    restoreContent: (rev: string) => restoreDocumentHistoryRevision(host, file, rev, isValidPath),
  };
}

export type DocumentHistoryOperations = ReturnType<typeof createDocumentHistoryOperations>;
