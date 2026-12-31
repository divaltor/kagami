import { z } from "zod";

export interface DatabaseUsageGetOptions {
  revs?: boolean;
  revs_info?: boolean;
  conflicts?: boolean;
  rev?: string;
}

export interface DatabaseUsageSource {
  info(): Promise<{ update_seq?: string | number }>;
  enumerateIds(): AsyncIterable<string>;
  get(id: string, options?: DatabaseUsageGetOptions): Promise<object | null | undefined>;
}

export interface DatabaseUsageProgress {
  phase: "reading" | "accounting";
  idsProcessed: number;
  revisionsProcessed: number;
  processed: number;
  total: number;
  totalIsFinal: boolean;
}

export type DatabaseUsageStatus = "complete" | "partial" | "failed" | "cancelled";

export type DatabaseUsageErrorCode =
  | "start_info_read_failed"
  | "start_update_seq_unavailable"
  | "end_info_read_failed"
  | "end_update_seq_unavailable"
  | "configuration_changed"
  | "id_enumeration_failed"
  | "revision_list_read_failed"
  | "revision_not_found"
  | "revision_read_failed"
  | "revision_document_invalid";

export interface DatabaseUsageError {
  code: DatabaseUsageErrorCode;
  id?: string;
  revision?: string;
}

export interface DatabaseUsageRow {
  title: string;
  id: string;
  path: string;
  revision: string;
  rev: string;
  revHash: string;
  uniqueChunkCount: number;
  sharedChunkCount: number;
  uniqueChunkSize: number;
  sharedChunkSize: number;
}

export interface DatabaseUsageResult {
  version: 1;
  kind: "usage";
  status: DatabaseUsageStatus;
  startUpdateSeq?: string | number;
  endUpdateSeq?: string | number;
  changedDuringRun?: boolean;
  rows: DatabaseUsageRow[];
  errors: DatabaseUsageError[];
}

const revisionInfoSchema = z.looseObject({
  rev: z.string().optional().catch(undefined),
  status: z.unknown().optional(),
});
type RevisionInfo = z.infer<typeof revisionInfoSchema>;
const revisionListSchema = z.looseObject({ _revs_info: z.unknown().optional() });
const usageEnvelopeSchema = z.looseObject({});
const usageMetadataSchema = z.looseObject({
  _id: z.string(),
  _rev: z.string(),
  path: z.string(),
  children: z
    .array(z.string())
    .nullish()
    .transform((children) => new Set(children ?? [])),
});
const usageChunkSchema = z.looseObject({
  _id: z.string(),
  _deleted: z.unknown().optional(),
  data: z.unknown().optional(),
});
const chunkDataSchema = z.string();

interface DocumentRevision {
  id: string;
  revision: string;
  path: string;
  chunks: Set<string>;
  uniqueChunks: Set<string>;
  sharedChunks: Set<string>;
  uniqueChunkSize: number;
  sharedChunkSize: number;
}

interface ChunkInfo {
  length: number;
  refCount: number;
}

const USAGE_ACCOUNTING_YIELD_EVERY = 64;

function getRevisionNumber(revision: string): string {
  const generation = revision.split("-")[0];
  return `${generation ? Number.parseInt(generation) : 0}`;
}

function getRevisionHash(revision: string): string {
  const hash = revision.split("-")[1];
  if (hash === undefined) throw new Error("invalid revision");
  return hash.substring(0, 6);
}

function getRevisionInfos(value: unknown): RevisionInfo[] {
  const list = z.array(z.unknown()).safeParse(value);
  if (!list.success) return [];
  return list.data.map((entry) => revisionInfoSchema.parse(entry));
}

export async function analyseDatabaseUsage(options: {
  source: DatabaseUsageSource;
  signal?: AbortSignal;
  onProgress?: (progress: DatabaseUsageProgress) => void;
}): Promise<DatabaseUsageResult> {
  const { source, signal, onProgress } = options;
  const errors: DatabaseUsageError[] = [];
  const documentMap = new Map<string, DocumentRevision[]>();
  const chunkMap = new Map<string, ChunkInfo>();
  const progress: DatabaseUsageProgress = {
    phase: "reading",
    idsProcessed: 0,
    revisionsProcessed: 0,
    processed: 0,
    total: 0,
    totalIsFinal: false,
  };
  let startUpdateSeq: string | number | undefined;
  let endUpdateSeq: string | number | undefined;
  let enumerationFailed = false;
  const reportProgress = () => {
    try {
      onProgress?.({ ...progress });
    } catch {
      // Progress observers do not participate in the analysis result.
    }
  };
  const isCancelled = () => signal?.aborted === true;
  let cancelled = isCancelled();
  let documentRevisionCount = 0;
  let referenceCount = 0;

  reportProgress();
  if (isCancelled()) cancelled = true;

  if (!cancelled) {
    try {
      const info = await source.info();
      startUpdateSeq = info.update_seq;
      if (startUpdateSeq === undefined) errors.push({ code: "start_update_seq_unavailable" });
    } catch {
      errors.push({ code: "start_info_read_failed" });
    }
    if (isCancelled()) cancelled = true;
  }

  let enumerationFinished = false;
  try {
    if (!cancelled && !isCancelled()) {
      for await (const id of source.enumerateIds()) {
        if (isCancelled()) {
          cancelled = true;
          break;
        }

        let revisionInfos: RevisionInfo[] = [];
        let revisionList: object | null | undefined;
        let revisionListReadFailed = false;
        try {
          revisionList = await source.get(id, { revs: true, revs_info: true, conflicts: true });
        } catch {
          if (!isCancelled()) {
            errors.push({ code: "revision_list_read_failed", id });
            revisionListReadFailed = true;
          }
        }
        if (isCancelled()) {
          cancelled = true;
          break;
        }
        if (revisionList) {
          try {
            revisionInfos = getRevisionInfos(revisionListSchema.parse(revisionList)._revs_info);
          } catch {
            errors.push({ code: "revision_list_read_failed", id });
          }
        } else if (!revisionListReadFailed) {
          errors.push({ code: "revision_list_read_failed", id });
        }

        progress.idsProcessed++;
        for (const revisionInfo of revisionInfos) {
          if (revisionInfo.status === "available" && revisionInfo.rev !== undefined) {
            progress.total++;
          }
        }
        reportProgress();
        if (isCancelled()) {
          cancelled = true;
          break;
        }

        for (const revisionInfo of revisionInfos) {
          if (isCancelled()) {
            cancelled = true;
            break;
          }
          if (revisionInfo.status !== "available") continue;
          const revision = revisionInfo.rev;
          if (revision === undefined) {
            errors.push({ code: "revision_document_invalid", id });
            continue;
          }

          let rawDocument: object | null | undefined;
          try {
            rawDocument = await source.get(id, { rev: revision });
          } catch {
            if (isCancelled()) {
              cancelled = true;
              break;
            }
            errors.push({ code: "revision_read_failed", id, revision });
            progress.revisionsProcessed++;
            progress.processed++;
            reportProgress();
            continue;
          }
          if (isCancelled()) {
            cancelled = true;
            break;
          }
          if (!rawDocument) {
            errors.push({ code: "revision_not_found", id, revision });
            progress.revisionsProcessed++;
            progress.processed++;
            reportProgress();
            continue;
          }

          try {
            const document = usageEnvelopeSchema.parse(rawDocument);
            if ("children" in document) {
              const {
                _id: documentId,
                _rev: documentRevision,
                path,
                children: chunks,
              } = usageMetadataSchema.parse(document);
              const revisions = documentMap.get(documentId) ?? [];
              revisions.push({
                id: documentId,
                revision: documentRevision,
                path,
                chunks,
                uniqueChunks: new Set(),
                sharedChunks: new Set(),
                uniqueChunkSize: 0,
                sharedChunkSize: 0,
              });
              documentMap.set(documentId, revisions);
              documentRevisionCount++;
              referenceCount += chunks.size;
            } else if (document.type === "leaf") {
              const chunk = usageChunkSchema.parse(document);
              if (!chunkMap.has(chunk._id) && !chunk._deleted) {
                const data = chunkDataSchema.parse(chunk.data);
                chunkMap.set(chunk._id, { length: data.length, refCount: 0 });
              }
            }
          } catch {
            errors.push({ code: "revision_document_invalid", id, revision });
          }
          progress.revisionsProcessed++;
          progress.processed++;
          reportProgress();
        }

        if (isCancelled()) cancelled = true;
        if (cancelled) break;
      }
      if (!cancelled && !isCancelled()) enumerationFinished = true;
    } else if (isCancelled()) {
      cancelled = true;
    }
  } catch {
    if (isCancelled()) cancelled = true;
    else {
      enumerationFailed = true;
      errors.push({ code: "id_enumeration_failed" });
    }
  }

  if (isCancelled()) cancelled = true;
  if (enumerationFinished) {
    progress.totalIsFinal = true;
    reportProgress();
    if (isCancelled()) cancelled = true;
  }

  const readingWasCancelled = cancelled;
  progress.phase = "accounting";
  progress.processed = 0;
  progress.total = referenceCount + documentRevisionCount + chunkMap.size;
  progress.totalIsFinal = true;
  reportProgress();

  let accountingCancelled = !readingWasCancelled && isCancelled();
  const rows: DatabaseUsageRow[] = [];
  const accountingErrors: DatabaseUsageError[] = [];
  const recordAccountingWork = () => {
    progress.processed++;
    return progress.processed % USAGE_ACCOUNTING_YIELD_EVERY === 0;
  };
  const yieldAfterAccountingBatch = async (): Promise<boolean> => {
    reportProgress();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    return readingWasCancelled || !isCancelled();
  };

  if (!readingWasCancelled && isCancelled()) accountingCancelled = true;

  if (!accountingCancelled) {
    // Keep the historical first-reference unique and later-reference shared accounting.
    for (const revisions of documentMap.values()) {
      for (const document of revisions) {
        for (const chunkId of document.chunks) {
          const chunk = chunkMap.get(chunkId);
          if (chunk) {
            if (chunk.refCount === 0) {
              document.uniqueChunks.add(chunkId);
              document.uniqueChunkSize += chunk.length;
            } else {
              document.sharedChunks.add(chunkId);
              document.sharedChunkSize += chunk.length;
            }
            chunk.refCount++;
          }
          if (recordAccountingWork() && !(await yieldAfterAccountingBatch())) {
            accountingCancelled = true;
            break;
          }
        }
        if (accountingCancelled) break;
      }
      if (accountingCancelled) break;
    }
  }

  if (!accountingCancelled) {
    for (const revisions of documentMap.values()) {
      for (const document of revisions) {
        const revisionNumber = getRevisionNumber(document.revision);
        let revisionHash: string;
        try {
          revisionHash = getRevisionHash(document.revision);
        } catch {
          accountingErrors.push({
            code: "revision_document_invalid",
            id: document.id,
            revision: document.revision,
          });
          if (recordAccountingWork() && !(await yieldAfterAccountingBatch())) {
            accountingCancelled = true;
            break;
          }
          continue;
        }
        rows.push({
          title: `${document.path} (${document.revision})`,
          id: document.id,
          path: document.path,
          revision: document.revision,
          rev: revisionNumber,
          revHash: revisionHash,
          uniqueChunkCount: document.uniqueChunks.size,
          sharedChunkCount: document.sharedChunks.size,
          uniqueChunkSize: document.uniqueChunkSize,
          sharedChunkSize: document.sharedChunkSize,
        });
        if (recordAccountingWork() && !(await yieldAfterAccountingBatch())) {
          accountingCancelled = true;
          break;
        }
      }
      if (accountingCancelled) break;
    }
  }

  let orphanChunkCount = 0;
  let orphanChunkSize = 0;
  if (!accountingCancelled) {
    for (const chunk of chunkMap.values()) {
      if (chunk.refCount === 0) {
        orphanChunkCount++;
        orphanChunkSize += chunk.length;
      }
      if (recordAccountingWork() && !(await yieldAfterAccountingBatch())) {
        accountingCancelled = true;
        break;
      }
    }
  }

  if (accountingCancelled) {
    cancelled = true;
    rows.length = 0;
  } else {
    errors.push(...accountingErrors);
    rows.push({
      title: "__orphan",
      id: "__orphan",
      path: "__orphan",
      revision: "1-xxxxx",
      rev: "1",
      revHash: "xxxxx",
      uniqueChunkCount: orphanChunkCount,
      sharedChunkCount: 0,
      uniqueChunkSize: orphanChunkSize,
      sharedChunkSize: 0,
    });
  }

  if (!cancelled && !isCancelled()) {
    try {
      const info = await source.info();
      endUpdateSeq = info.update_seq;
      if (endUpdateSeq === undefined) errors.push({ code: "end_update_seq_unavailable" });
    } catch {
      errors.push({ code: "end_info_read_failed" });
    }
  }

  if (isCancelled()) cancelled = true;
  reportProgress();
  if (isCancelled()) cancelled = true;
  const changedDuringRun =
    startUpdateSeq === undefined || endUpdateSeq === undefined ? undefined : startUpdateSeq !== endUpdateSeq;
  const snapshotUncertain = startUpdateSeq === undefined || endUpdateSeq === undefined;
  const hasDocumentRows = rows.length > 1;
  let status: DatabaseUsageStatus;
  if (cancelled) status = "cancelled";
  else if (changedDuringRun === true || snapshotUncertain) status = "partial";
  else if (enumerationFailed && !hasDocumentRows) status = "failed";
  else if (errors.length > 0) status = "partial";
  else status = "complete";

  return {
    version: 1,
    kind: "usage",
    status,
    ...(startUpdateSeq === undefined ? {} : { startUpdateSeq }),
    ...(endUpdateSeq === undefined ? {} : { endUpdateSeq }),
    ...(changedDuringRun === undefined ? {} : { changedDuringRun }),
    rows,
    errors,
  };
}
