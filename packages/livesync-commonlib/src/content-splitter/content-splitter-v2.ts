import { ChunkAlgorithms } from "@lib/common/types.ts";
import { splitPieces2V2 } from "@lib/string-and-binary/chunks.ts";
import { splitPieces2WorkerV2 } from "#worker";
import type { ContentSplitterOptions, SplitOptions } from "./content-splitter.ts";
import { ContentSplitterBase } from "./content-splitter-base.ts";

/**
 * Content splitter for version 2, which supports segmenter-based splitting.
 */
export class ContentSplitterV2 extends ContentSplitterBase {
  static override isAvailableFor(setting: ContentSplitterOptions): boolean {
    const settings = setting.settingService.currentSettings();
    return (
      settings.chunkSplitterVersion === ChunkAlgorithms.V2 ||
      settings.chunkSplitterVersion === ChunkAlgorithms.V2Segmenter
    );
  }
  async processSplit(
    options: SplitOptions,
  ): Promise<AsyncGenerator<string, void, unknown> | Generator<string, void, unknown>> {
    const split = options.useWorker ? splitPieces2WorkerV2 : splitPieces2V2;
    return (
      await split(
        options.blob,
        options.pieceSize,
        options.plainSplit,
        options.minimumChunkSize,
        options.path,
        options.useSegmenter,
      )
    )();
  }
}
