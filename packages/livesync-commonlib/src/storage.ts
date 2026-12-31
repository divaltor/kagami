/** Host-neutral path identity, namespace, and storage resolution contracts. */
export type {
  FilePath,
  DocumentPath,
  StoragePath,
  PathComparisonKey,
  PathComparisonSettings,
  DocumentPathParts,
  DirectoryEntry,
  ReadDirectory,
  ResolvedRename,
  StorageEntry,
  StoragePathResolver,
  StoragePathResolverOptions,
} from "./platform/path-types.ts";
export { FilePathIndex } from "./platform/file-path-index.ts";
export type { FileNameLookup, FileNameReadOptions, FilePathDelta } from "./platform/file-path-index.ts";
export {
  parseFilePath,
  parseDocumentPath,
  splitDocumentPath,
  joinDocumentPath,
  getStoragePathComparisonKey,
  getDocumentPathComparisonKey,
} from "./platform/path-comparison.ts";
export { createStoragePathResolver, AmbiguousNormalisedPathError } from "./platform/storage-path-resolution.ts";
