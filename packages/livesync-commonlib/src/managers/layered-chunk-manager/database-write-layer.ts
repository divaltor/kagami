import { LiveSyncError } from "@lib/common/ls-error";
import type { EntryLeaf, DocumentID, EntryDoc } from "@lib/common/types";
import type { IWriteLayer } from "./chunk-layer-interfaces";
import type { ChunkWriteOptions, WriteResult } from "./types.ts";

/**
 * Database write layer - writes chunks to the database
 */

export class DatabaseWriteLayer implements IWriteLayer {
  private persisted = new Set<DocumentID>();
  private generation = 0;

  constructor(
    private database: PouchDB.Database<EntryDoc>,
    private maxKnownChunks = 10000,
  ) {}

  invalidate(id?: DocumentID): void {
    this.generation++;
    if (id === undefined) this.persisted.clear();
    else this.persisted.delete(id);
  }

  async write(
    chunks: EntryLeaf[],
    options: ChunkWriteOptions | undefined = undefined,
    origin: DocumentID,
    next: (remaining: EntryLeaf[]) => Promise<WriteResult>,
  ): Promise<WriteResult> {
    if (chunks.length === 0) {
      return next([]);
    }

    try {
      const uniqueChunks = [...new Map(chunks.map((chunk) => [chunk._id, chunk])).values()];
      const pending = uniqueChunks.filter((chunk) => options?.force || !this.persisted.has(chunk._id));
      const generation = this.generation;
      const result = pending.length > 0 ? await this.database.bulkDocs(pending, { new_edits: !options?.force }) : [];
      const failed = result.filter((res) => "error" in res) as PouchDB.Core.Error[];

      // Check for non-409 errors
      if (failed.some((res) => res.status !== 409)) {
        throw new LiveSyncError(`Failed to write chunks: ${failed.map((res) => res.error).join(", ")}`, {
          status: 500,
        });
      }
      if (generation === this.generation) {
        for (const response of result) {
          if (!response.id || !(("ok" in response && response.ok) || ("status" in response && response.status === 409)))
            continue;
          this.persisted.add(response.id as DocumentID);
          if (this.persisted.size > this.maxKnownChunks) {
            const oldest = this.persisted.values().next().value;
            if (oldest !== undefined) this.persisted.delete(oldest);
          }
        }
      }

      // Handle 409 conflicts
      const conflictedChunkIDs = failed.filter((res) => typeof res.id === "string").map((res) => res.id as DocumentID);

      // Pass chunks to next layer (e.g., CacheLayer)
      const nextResult = await next(chunks);

      // Merge results
      const writeResult: WriteResult = {
        result: true,
        processed: {
          cached: nextResult.processed.cached,
          hotPack: nextResult.processed.hotPack,
          written: result.length - failed.length,
          duplicated: conflictedChunkIDs.length + chunks.length - pending.length,
        },
      };

      if (conflictedChunkIDs.length > 0) {
        // TODO: Handle conflict resolution if needed
      }

      return writeResult;
    } catch (error) {
      if (error instanceof LiveSyncError) {
        throw error;
      }
      throw new LiveSyncError(`Database write layer error!`, { status: 500, cause: error as Error });
    }
  }
}
