import DiffMatchPatch from "diff-match-patch";
import type { ConflictPolicy } from "@/domain/settings";
import type { ConflictChoice, NoteDoc } from "@/domain/types";
import type { LocalDB, LocalDbConfig, LocalFileContent, LocalFilePayload } from "@/storage/local-db";

export interface ConflictContext {
  readonly path: string;
  readonly localDoc: NoteDoc;
  readonly remoteDoc: NoteDoc;
  readonly localText?: string;
  readonly remoteText?: string;
  readonly isBinary: boolean;
}

export type ConflictPrompt = (context: ConflictContext) => Promise<ConflictChoice>;

export type ConflictResolutionResult =
  | { readonly status: "none" }
  | { readonly status: "resolved"; readonly winningText?: string; readonly winner: "local" | "remote" | "merged" }
  | { readonly status: "postponed" };

export function tryAutoMergeText(baseText: string, localText: string, remoteText: string): string | undefined {
  if (localText === remoteText) return localText;
  const dmp = new DiffMatchPatch();
  const patches = dmp.patch_make(baseText, remoteText);
  const [merged, results] = dmp.patch_apply(patches, localText);
  for (const applied of results) {
    if (!applied) return undefined;
  }
  return merged;
}

export function concatConflictText(path: string, localText: string, remoteText: string): string {
  return `${localText}\n\n<!-- Conflict in ${path} -->\n\n${remoteText}`;
}

interface LoadedConflictPair {
  readonly winning: NoteDoc & { readonly _rev: string };
  readonly remoteDoc: NoteDoc;
  readonly conflictRev: string;
  readonly path: string;
  readonly localContent: LocalFileContent;
  readonly remoteContent: LocalFileContent;
}

interface MutableConflictContext {
  path: string;
  localDoc: NoteDoc;
  remoteDoc: NoteDoc;
  isBinary: boolean;
  localText?: string;
  remoteText?: string;
}

function buildConflictContext(pair: LoadedConflictPair): ConflictContext {
  const isBinary = pair.localContent.kind === "binary" || pair.remoteContent.kind === "binary";
  const ctx: MutableConflictContext = {
    path: pair.path,
    localDoc: pair.winning,
    remoteDoc: pair.remoteDoc,
    isBinary,
  };
  if (pair.localContent.kind === "text") ctx.localText = pair.localContent.text;
  if (pair.remoteContent.kind === "text") ctx.remoteText = pair.remoteContent.text;
  return ctx;
}

export class ConflictResolver {
  constructor(
    private readonly db: LocalDB,
    private readonly promptUser: ConflictPrompt,
  ) {}

  private async loadConflictPair(docId: string): Promise<LoadedConflictPair | "none" | "postponed"> {
    const winning = await this.db.getNoteById(docId, true);
    const conflictRev = winning?._conflicts?.[0];
    if (winning === undefined || winning._rev === undefined || conflictRev === undefined) return "none";
    const remoteDoc = await this.db.getRevision(docId, conflictRev);
    if (remoteDoc === undefined) return "none";
    const localContent = await this.db.readNoteContent(winning);
    const remoteContent = await this.db.readNoteContent(remoteDoc);
    if (localContent.kind === "missing-chunks" || remoteContent.kind === "missing-chunks") return "postponed";
    return {
      winning: { ...winning, _rev: winning._rev },
      remoteDoc,
      conflictRev,
      path: this.db.getPathForDoc(winning),
      localContent,
      remoteContent,
    };
  }

  async resolveIfConflicted(
    docId: string,
    policy: ConflictPolicy,
    config: LocalDbConfig,
  ): Promise<ConflictResolutionResult> {
    const loaded = await this.loadConflictPair(docId);
    if (loaded === "none") return { status: "none" };
    if (loaded === "postponed") return { status: "postponed" };

    if (
      loaded.localContent.kind === "text" &&
      loaded.remoteContent.kind === "text" &&
      loaded.localContent.text === loaded.remoteContent.text
    ) {
      await this.db.resolveConflict(docId, loaded.winning._rev, [loaded.conflictRev]);
      return { status: "resolved", winningText: loaded.localContent.text, winner: "local" };
    }

    const choice = await this.chooseResolution(policy, loaded);
    return await this.applyChoice(docId, loaded, choice, config);
  }

  private async tryThreeWayMerge(pair: LoadedConflictPair): Promise<string | undefined> {
    if (pair.localContent.kind !== "text" || pair.remoteContent.kind !== "text") return undefined;
    const ancestor = await this.db.findCommonAncestorDoc(pair.winning._id, pair.winning._rev, pair.conflictRev);
    if (ancestor === undefined) return undefined;
    const baseContent = await this.db.readNoteContent(ancestor);
    if (baseContent.kind !== "text") return undefined;
    return tryAutoMergeText(baseContent.text, pair.localContent.text, pair.remoteContent.text);
  }

  private async chooseResolution(policy: ConflictPolicy, pair: LoadedConflictPair): Promise<ConflictChoice> {
    const ctx = buildConflictContext(pair);
    switch (policy) {
      case "newer":
        return ctx.remoteDoc.mtime > ctx.localDoc.mtime ? { kind: "keep-remote" } : { kind: "keep-local" };
      case "auto-merge": {
        const merged = await this.tryThreeWayMerge(pair);
        if (merged !== undefined) return { kind: "use-merged", content: merged };
        return await this.promptUser(ctx);
      }
      case "ask":
        return await this.promptUser(ctx);
    }
  }

  private async applyChoice(
    docId: string,
    pair: LoadedConflictPair,
    choice: ConflictChoice,
    config: LocalDbConfig,
  ): Promise<ConflictResolutionResult> {
    switch (choice.kind) {
      case "cancel":
        return { status: "postponed" };
      case "keep-local":
        await this.db.resolveConflict(docId, pair.winning._rev, [pair.conflictRev]);
        return { status: "resolved", winner: "local" };
      case "keep-remote": {
        const payload: LocalFilePayload = {
          path: pair.path,
          ctime: pair.remoteDoc.ctime,
          mtime: pair.remoteDoc.mtime,
          size: pair.remoteDoc.size,
          content: pair.remoteContent,
        };
        await this.db.resolveConflict(docId, pair.winning._rev, [pair.conflictRev], { payload, config });
        if (pair.remoteContent.kind === "text") {
          return { status: "resolved", winner: "remote", winningText: pair.remoteContent.text };
        }
        return { status: "resolved", winner: "remote" };
      }
      case "use-merged":
      case "keep-both": {
        const payload: LocalFilePayload = {
          path: pair.path,
          ctime: Math.min(pair.winning.ctime, pair.remoteDoc.ctime),
          mtime: Date.now(),
          size: new TextEncoder().encode(choice.content).byteLength,
          content: { kind: "text", text: choice.content },
        };
        await this.db.resolveConflict(docId, pair.winning._rev, [pair.conflictRev], { payload, config });
        return { status: "resolved", winningText: choice.content, winner: "merged" };
      }
    }
  }
}
