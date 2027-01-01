import DiffMatchPatch from "diff-match-patch";
import type { CouchDoc } from "@/domain/couch-doc";
import type { Settings } from "@/domain/settings";
import type { LocalDb } from "@/storage/local-db";
import { PathCodec } from "@/storage/path-codec";

export * as Conflicts from "@/sync/conflicts";

export type Choice =
  | { readonly kind: "keep-local" }
  | { readonly kind: "keep-remote" }
  | { readonly kind: "use-merged"; readonly content: string }
  | { readonly kind: "keep-both"; readonly content: string }
  | { readonly kind: "cancel" };

export interface Context {
  readonly path: string;
  readonly local: CouchDoc.Note;
  readonly remote: CouchDoc.Note;
  readonly content:
    | { readonly kind: "text"; readonly local: string; readonly remote: string }
    | { readonly kind: "binary" };
}

export type Prompt = (context: Context) => Promise<Choice>;

export type Result =
  | { readonly status: "none" }
  | { readonly status: "resolved" }
  | { readonly status: "cancelled" }
  | { readonly status: "missing-chunks"; readonly missingIds: readonly string[] };

const KEEP_LOCAL: Choice = { kind: "keep-local" };
const MISSING_CHUNKS = "missing-chunks";

interface Pair {
  readonly path: string;
  readonly winning: CouchDoc.Note & { readonly _rev: string };
  readonly remote: CouchDoc.Note;
  readonly conflictRev: string;
  readonly localContent: LocalDb.Content;
  readonly remoteContent: LocalDb.Content;
}

export function merge(base: string, local: string, remote: string): string | null {
  if (local === remote) return local;
  const dmp = new DiffMatchPatch();
  const [merged, applied] = dmp.patch_apply(dmp.patch_make(base, remote), local);
  return applied.every(Boolean) ? merged : null;
}

export function concat(path: string, local: string, remote: string): string {
  return `${local}\n\n<!-- Conflict in ${path} -->\n\n${remote}`;
}

export class Resolver {
  constructor(
    private readonly db: LocalDb.Store,
    private readonly prompt: Prompt,
  ) {}

  async resolve(docId: string, policy: Settings.ConflictPolicy): Promise<Result> {
    const loaded = await this.load(docId);
    if (loaded.status !== "loaded") return loaded;
    const pair = loaded.pair;
    const pairTexts = texts(pair);
    const same = pairTexts !== null && pairTexts.local === pairTexts.remote;
    return await this.apply(pair, same ? KEEP_LOCAL : await this.choose(policy, pair));
  }

  private async load(
    docId: string,
  ): Promise<
    | { readonly status: "loaded"; readonly pair: Pair }
    | { readonly status: "none" }
    | { readonly status: "missing-chunks"; readonly missingIds: readonly string[] }
  > {
    const winning = await this.db.getNote(docId, { conflicts: true });
    const conflictRev = winning?._conflicts?.[0];
    if (winning?._rev === undefined || conflictRev === undefined) return { status: "none" };
    const remote = await this.db.getNote(docId, { rev: conflictRev });
    if (remote === null) return { status: "none" };
    const localContent = await this.db.readContent(winning);
    const remoteContent = await this.db.readContent(remote);
    if (localContent.kind === MISSING_CHUNKS || remoteContent.kind === MISSING_CHUNKS) {
      return { status: MISSING_CHUNKS, missingIds: missingChunkIds(localContent, remoteContent) };
    }
    const pair = {
      path: PathCodec.fromNote(winning),
      winning: { ...winning, _rev: winning._rev },
      remote,
      conflictRev,
      localContent,
      remoteContent,
    };
    return { status: "loaded", pair };
  }

  private async choose(policy: Settings.ConflictPolicy, pair: Pair): Promise<Choice> {
    switch (policy) {
      case "newer":
        return pair.remote.mtime > pair.winning.mtime ? { kind: "keep-remote" } : KEEP_LOCAL;
      case "auto-merge": {
        const merged = await this.threeWayMerge(pair);
        return merged === null ? await this.prompt(context(pair)) : { kind: "use-merged", content: merged };
      }
      case "ask":
        return await this.prompt(context(pair));
    }
  }

  private async threeWayMerge(pair: Pair): Promise<string | null> {
    const pairTexts = texts(pair);
    if (pairTexts === null) return null;
    const ancestor = await this.db.commonAncestor(pair.winning._id, pair.winning._rev, pair.conflictRev);
    if (ancestor === null) return null;
    const base = await this.db.readContent(ancestor);
    return base.kind === "text" ? merge(base.text, pairTexts.local, pairTexts.remote) : null;
  }

  private async apply(pair: Pair, choice: Choice): Promise<Result> {
    const resolveWith = async (replacement: LocalDb.File | null) => {
      await this.db.resolveConflict(pair.winning._id, pair.winning._rev, [pair.conflictRev], replacement);
      return { status: "resolved" } as const;
    };
    switch (choice.kind) {
      case "cancel":
        return { status: "cancelled" };
      case "keep-local":
        return await resolveWith(null);
      case "keep-remote":
        return await resolveWith({
          path: pair.path,
          ctime: pair.remote.ctime,
          mtime: pair.remote.mtime,
          size: pair.remote.size,
          content: pair.remoteContent,
        });
      case "use-merged":
      case "keep-both":
        return await resolveWith({
          path: pair.path,
          ctime: Math.min(pair.winning.ctime, pair.remote.ctime),
          mtime: Date.now(),
          size: new TextEncoder().encode(choice.content).byteLength,
          content: { kind: "text", text: choice.content },
        });
    }
  }
}

function context(pair: Pair): Context {
  const pairTexts = texts(pair);
  const content = pairTexts === null ? { kind: "binary" as const } : { kind: "text" as const, ...pairTexts };
  return { path: pair.path, local: pair.winning, remote: pair.remote, content };
}

function missingChunkIds(local: LocalDb.ReadResult, remote: LocalDb.ReadResult): string[] {
  const missing = [
    ...(local.kind === MISSING_CHUNKS ? local.missingIds : []),
    ...(remote.kind === MISSING_CHUNKS ? remote.missingIds : []),
  ];
  return [...new Set(missing)];
}

function texts(pair: Pair): { readonly local: string; readonly remote: string } | null {
  if (pair.localContent.kind !== "text" || pair.remoteContent.kind !== "text") return null;
  return { local: pair.localContent.text, remote: pair.remoteContent.text };
}
