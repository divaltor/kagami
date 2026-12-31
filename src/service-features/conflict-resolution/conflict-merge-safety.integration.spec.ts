import { afterEach, describe, expect, it, mock, vi } from "bun:test";
import PouchDB from "pouchdb-core";
import MemoryAdapter from "pouchdb-adapter-memory";
import { AUTO_MERGED, MISSING_OR_ERROR } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type {
  DocumentID,
  FilePathWithPrefix,
  LoadedEntry,
  MetaEntry,
  UXFileInfo,
  diff_result,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createConflictResolutionOperations } from "./operations";
import type { ConflictResolutionOperationsDependencies } from "./operations";
import {
  ConcatenationStatuses,
  storeConcatenatedText,
} from "@/service-features/interactive-conflict-resolution/store-concatenated-text";
import type { IncompleteDocumentsDependencies } from "@/service-features/startup-lifecycle/incomplete-documents";

PouchDB.plugin(MemoryAdapter);

// The scan's path validation imports the Obsidian host module, which is unavailable under Bun.
void mock.module("@/deps.ts", () => ({ normalizePath: (path: string) => path, Platform: {}, requestUrl: vi.fn() }));
const { checkIncompleteDocuments } = await import("@/service-features/startup-lifecycle/incomplete-documents");

/*
 * These tests keep PouchDB real: revision trees, `_conflicts`, MVCC and
 * `put(..., { force: true })` all come from pouchdb-core. The database file
 * access adapter below reproduces only the write policy of the commonlib
 * `storeWithBaseRevision` ("force-base": `put` with `force: true` under the
 * supplied base) and `storeWithLiveBaseRevision` ("live-base": ordinary `put`),
 * with Metadata documents that reference one inline Chunk each.
 */

type Meta = { path: string; children: string[]; type: "plain"; size: number; mtime: number; ctime: number };
type Chunk = { type: "leaf"; data: string };
type Doc = Meta | Chunk | { path: string; corrupt: true };
type Db = PouchDB.Database<Doc>;

const FILE = "notes/merge.md" as FilePathWithPrefix;
const encoder = new TextEncoder();
const databases: Db[] = [];

function openDatabase(): Db {
  const db = new PouchDB<Doc>(`merge-safety-${crypto.randomUUID()}`, { adapter: "memory" });
  databases.push(db);
  return db;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.destroy()));
});

async function putChunk(db: Db, data: string): Promise<string> {
  const id = `h:${crypto.randomUUID()}`;
  await db.put({ _id: id, type: "leaf", data });
  return id;
}

async function metaFor(db: Db, path: string, data: string, mtime: number): Promise<Meta> {
  return {
    path,
    children: [await putChunk(db, data)],
    type: "plain",
    size: encoder.encode(data).byteLength,
    mtime,
    ctime: mtime,
  };
}

/** Import an exact revision with its ancestry, as replication would. */
async function importRevision(db: Db, id: string, body: Doc, revs: string[]): Promise<void> {
  const ids = revs.map((rev) => rev.slice(rev.indexOf("-") + 1)).reverse();
  const start = Number(revs[revs.length - 1].split("-")[0]);
  await db.bulkDocs([{ _id: id, ...body, _rev: revs[revs.length - 1], _revisions: { start, ids } }], {
    new_edits: false,
  });
}

/** Create `1-base` with the conflicting children `2-left` (winner) and `2-right`. */
async function seedConflict(db: Db, left = "shared\nleft\n", right = "shared\nright\n"): Promise<void> {
  await importRevision(db, FILE, await metaFor(db, FILE, "shared\n", 1000), ["1-base"]);
  await importRevision(db, FILE, await metaFor(db, FILE, left, 2000), ["1-base", "2-left"]);
  await importRevision(db, FILE, await metaFor(db, FILE, right, 3000), ["1-base", "2-right"]);
  const winner = await db.get(FILE, { conflicts: true });
  expect(winner._rev).toBe("2-right");
}

async function readData(db: Db, rev?: string): Promise<string> {
  const meta = (await db.get(FILE, rev ? { rev } : {})) as Meta;
  const chunks = await Promise.all(meta.children.map(async (id) => ((await db.get(id)) as Chunk).data));
  return chunks.join("");
}

async function leaves(db: Db): Promise<string[]> {
  const doc = await db.get(FILE, { conflicts: true });
  return [doc._rev, ...(doc._conflicts ?? [])].sort();
}

function isMissing(error: unknown): boolean {
  return (error as { status?: number }).status === 404;
}

function createFileAccess(db: Db) {
  const store = async (file: UXFileInfo, baseRevision: string | undefined, live: boolean) => {
    const data = await file.body.text();
    const doc = { _id: file.path, _rev: baseRevision, ...(await metaFor(db, file.path, data, file.stat.mtime)) };
    try {
      const result = live ? await db.put(doc) : await db.put(doc, { force: true });
      return result.ok ? result.rev : false;
    } catch (error) {
      if ((error as { status?: number }).status === 409) return false;
      throw error;
    }
  };
  return {
    fetchEntryMeta: vi.fn(async (path: FilePathWithPrefix | { path: string }, rev?: string) => {
      const id = typeof path === "string" ? path : path.path;
      try {
        const doc = await db.get(id, rev ? { rev } : {});
        return "children" in doc ? (doc as unknown as MetaEntry) : false;
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
    }),
    getConflictedRevs: vi.fn(async (path: FilePathWithPrefix | { path: string }) => {
      const id = typeof path === "string" ? path : path.path;
      return (await db.get(id, { conflicts: true }))._conflicts ?? [];
    }),
    readRevisionPath: vi.fn(async (id: DocumentID, rev: string) => ((await db.get(id, { rev })) as Meta).path),
    storeWithBaseRevision: vi.fn((file: UXFileInfo, base: string | undefined) => store(file, base, false)),
    storeWithLiveBaseRevision: vi.fn((file: UXFileInfo, base: string) => store(file, base, true)),
  };
}

function createOperations(db: Db, beforeStore?: () => Promise<void>) {
  const access = createFileAccess(db);
  const storeWithBaseRevision = access.storeWithBaseRevision;
  access.storeWithBaseRevision = vi.fn(async (file: UXFileInfo, base: string | undefined) => {
    await beforeStore?.();
    return await storeWithBaseRevision(file, base);
  });
  const tryAutoMerge = vi.fn(async (path: FilePathWithPrefix) => {
    const doc = await db.get(path, { conflicts: true });
    const conflictedRev = doc._conflicts![0];
    const left = await readData(db, doc._rev);
    const right = await readData(db, conflictedRev);
    const base = await readData(db, "1-base");
    const lines = [...new Set([...base.split("\n"), ...left.split("\n"), ...right.split("\n")])];
    return { result: lines.join("\n"), conflictedRev, path };
  });
  const deleteRevisionFromDB = vi.fn(async (path: FilePathWithPrefix, rev: string) => {
    await db.remove(path, rev);
    return true;
  });
  const dbToStorage = vi.fn(async () => true);
  const dependencies: ConflictResolutionOperationsDependencies = {
    events: { emitEvent: vi.fn() },
    databaseFileAccess: access,
    fileHandler: { deleteRevisionFromDB, dbToStorage },
    path: { path2id: vi.fn(async (path: string) => path as DocumentID) },
    localDatabase: () => ({ tryAutoMerge }) as never,
    conflict: {
      queueCheckFor: vi.fn(),
      resolveByDeletingRevision: vi.fn((path, rev, subTitle) =>
        operations.resolveByDeletingRevision(path, rev, subTitle),
      ),
      resolveByUserInteraction: vi.fn(),
      reportConflictStatus: vi.fn(),
    },
    replication: { replicateUnattendedByEvent: vi.fn() },
    appLifecycle: { isSuspended: () => false },
    vault: { getActiveFilePath: () => undefined },
    storageAccess: { getFileNames: vi.fn(async () => []) },
    currentSettings: () => ({
      disableMarkdownAutoMerge: false,
      resolveConflictsByNewerFile: false,
      syncAfterMerge: false,
      showMergeDialogOnlyOnActive: false,
    }),
    log: vi.fn(),
  };
  const operations = createConflictResolutionOperations(dependencies);
  return { operations, access, deleteRevisionFromDB, dbToStorage };
}

describe("revision-bound automatic merge with real PouchDB MVCC", () => {
  it("stores the merge as a child of the examined winner and retires the conflicting leaf", async () => {
    const db = openDatabase();
    await seedConflict(db);
    const { operations, access } = createOperations(db);

    await expect(operations.checkConflictAndPerformAutoMerge(FILE)).resolves.toBe(AUTO_MERGED);

    expect(access.storeWithBaseRevision).toHaveBeenCalledWith(expect.anything(), "2-right");
    const winner = await db.get(FILE, { conflicts: true, revs: true });
    expect(winner._conflicts).toBeUndefined();
    expect(winner._rev.startsWith("3-")).toBe(true);
    expect(winner._revisions!.ids.slice(1)).toEqual(["right", "base"]);
    expect(await readData(db)).toBe("shared\n\nright\nleft");
    expect(await leaves(db)).not.toContain("2-left");
  });

  it("keeps a revision committed after comparison as a separate live leaf", async () => {
    const db = openDatabase();
    await seedConflict(db);
    const unseen = async () => {
      await importRevision(db, FILE, await metaFor(db, FILE, "unseen edit\n", 9000), ["1-base", "2-right", "3-unseen"]);
    };
    const { operations, access } = createOperations(db, unseen);

    const result = await operations.checkConflictAndPerformAutoMerge(FILE);

    // force-base writes below the examined base; it never replaces the unseen child.
    expect(access.storeWithBaseRevision).toHaveBeenCalledWith(expect.anything(), "2-right");
    expect(result).toBe(AUTO_MERGED);
    const live = await leaves(db);
    expect(live).toContain("3-unseen");
    expect(live).toHaveLength(2);
    expect(await readData(db, "3-unseen")).toBe("unseen edit\n");
    const merged = live.find((rev) => rev !== "3-unseen")!;
    expect(await readData(db, merged)).toBe("shared\n\nright\nleft");
    expect(await leaves(db)).not.toContain("2-left");
  });

  it("refuses the merge when the examined winner cannot be identified", async () => {
    const db = openDatabase();
    await seedConflict(db);
    const { operations, access } = createOperations(db);
    access.fetchEntryMeta.mockResolvedValueOnce(false);

    await expect(operations.checkConflictAndPerformAutoMerge(FILE)).resolves.toBe(MISSING_OR_ERROR);

    expect(access.storeWithBaseRevision).not.toHaveBeenCalled();
    expect(await leaves(db)).toEqual(["2-left", "2-right"]);
  });
});

describe("revision-bound interactive concatenation with real PouchDB MVCC", () => {
  async function reviewed(db: Db): Promise<diff_result> {
    const leaf = async (rev: string) => {
      const meta = (await db.get(FILE, { rev })) as Meta;
      return { ...meta, rev, datatype: "plain", data: await readData(db, rev) } as unknown as LoadedEntry & {
        rev: string;
      };
    };
    return {
      left: await leaf("2-right"),
      right: await leaf("2-left"),
      diff: [
        [0, "shared\n"],
        [-1, "right\n"],
        [1, "left\n"],
      ],
    } as unknown as diff_result;
  }

  function concatenationDependencies(db: Db) {
    const access = createFileAccess(db);
    return {
      access,
      dependencies: {
        databaseFileAccess: access,
        path: { path2id: vi.fn(async (path: string) => path as DocumentID) },
        currentSettings: () => ({}),
      },
    };
  }

  it("stores the concatenation under the displayed winner while it is still live", async () => {
    const db = openDatabase();
    await seedConflict(db);
    const { dependencies } = concatenationDependencies(db);

    const result = await storeConcatenatedText(dependencies, FILE, FILE as unknown as DocumentID, await reviewed(db));

    expect(result).toEqual({ status: ConcatenationStatuses.SAVE.SAVED, path: FILE });
    const winner = await db.get(FILE, { conflicts: true, revs: true });
    expect(winner._revisions!.ids.slice(1)).toEqual(["right", "base"]);
    expect(await readData(db)).toBe("shared\nright\nleft\n");
    expect(winner._conflicts).toEqual(["2-left"]);
  });

  it("refuses a filename choice after an unseen revision replaced the displayed winner", async () => {
    const db = openDatabase();
    await seedConflict(db);
    const shown = await reviewed(db);
    await importRevision(db, FILE, await metaFor(db, FILE, "unseen edit\n", 9000), ["1-base", "2-right", "3-unseen"]);
    const { dependencies, access } = concatenationDependencies(db);

    // A filename choice applies only to a case-only path conflict.
    shown.right = { ...shown.right, path: "notes/Merge.md" as FilePathWithPrefix };

    const result = await storeConcatenatedText(dependencies, FILE, FILE as unknown as DocumentID, shown, "2-right");

    expect(access.storeWithLiveBaseRevision).toHaveBeenCalledWith(expect.anything(), "2-right");
    expect(result).toEqual({ status: ConcatenationStatuses.SAVE.DATABASE_WRITE_REFUSED, path: FILE });
    expect(await leaves(db)).toEqual(["2-left", "3-unseen"]);
    expect(await readData(db, "3-unseen")).toBe("unseen edit\n");
  });

  it("keeps an unseen winner as a live leaf when ordinary concatenation writes below the displayed base", async () => {
    const db = openDatabase();
    await seedConflict(db);
    const shown = await reviewed(db);
    await importRevision(db, FILE, await metaFor(db, FILE, "unseen edit\n", 9000), ["1-base", "2-right", "3-unseen"]);
    const { dependencies } = concatenationDependencies(db);

    const result = await storeConcatenatedText(dependencies, FILE, FILE as unknown as DocumentID, shown);

    expect(result.status).toBe(ConcatenationStatuses.SAVE.SAVED);
    const live = await leaves(db);
    expect(live).toHaveLength(3);
    expect(live).toContain("3-unseen");
    expect(await readData(db, "3-unseen")).toBe("unseen edit\n");
  });
});

describe("resolveByNewest with an unreadable conflicting leaf", () => {
  it("returns false and leaves every revision in PouchDB", async () => {
    const db = openDatabase();
    await importRevision(db, FILE, await metaFor(db, FILE, "shared\n", 1000), ["1-base"]);
    await importRevision(db, FILE, await metaFor(db, FILE, "readable\n", 2000), ["1-base", "2-readable"]);
    await importRevision(db, FILE, { path: FILE, corrupt: true }, ["1-base", "2-unreadable"]);
    const before = await leaves(db);
    const { operations, deleteRevisionFromDB, dbToStorage } = createOperations(db);

    await expect(operations.resolveByNewest(FILE)).resolves.toBe(false);

    expect(deleteRevisionFromDB).not.toHaveBeenCalled();
    expect(dbToStorage).not.toHaveBeenCalled();
    expect(before).toEqual(["2-readable", "2-unreadable"]);
    expect(await leaves(db)).toEqual(before);
  });
});

describe("checkIncompleteDocuments against real PouchDB", () => {
  function scanDependencies(db: Db, storage: Map<string, string>) {
    const kv = new Map<string, unknown>();
    const askSelectStringDialogue = vi.fn(
      async (_message: string, _buttons: readonly string[], _options: object): Promise<false> => false,
    );
    const dependencies: IncompleteDocumentsDependencies = {
      localDatabase: {
        async *findAllNormalDocs(options?: { conflicts?: boolean }) {
          const all = await db.allDocs({ include_docs: true, conflicts: options?.conflicts });
          for (const row of all.rows) {
            if (row.doc && "children" in row.doc) yield row.doc as never;
          }
        },
        getDBEntryFromMeta: (async (meta: Meta & { _id: string }) => {
          const chunks = await Promise.all(meta.children.map(async (id) => ((await db.get(id)) as Chunk).data));
          return { ...meta, data: chunks.join(""), datatype: "plain" };
        }) as never,
      },
      getPath: (doc) => (doc as unknown as Meta).path as FilePathWithPrefix,
      isTargetFile: async () => true,
      storageAccess: {
        statHidden: async (path: string) => {
          const content = storage.get(path);
          if (content === undefined) return null;
          return { type: "file", size: encoder.encode(content).byteLength, mtime: 1, ctime: 1 } as never;
        },
        readHiddenFileBinary: async (path: string) => {
          const content = storage.get(path);
          if (content === undefined) throw new Error(`missing ${path}`);
          return encoder.encode(content).buffer;
        },
        getFileStub: vi.fn(),
      },
      fileHandler: { storeFileToDB: vi.fn() },
      keyValueDB: {
        get: (async (key: string) => kv.get(key)) as never,
        set: (async (key: string, value: unknown) => {
          kv.set(key, value);
          return key;
        }) as never,
      },
      noticeGroups: { setItem: vi.fn(), finish: vi.fn() },
      confirm: { askSelectStringDialogue },
      log: vi.fn(),
    };
    return { dependencies, kv, askSelectStringDialogue };
  }

  it("misses an equal-length divergent file automatically but reports it on a manual scan", async () => {
    const db = openDatabase();
    await db.put({ _id: FILE, ...(await metaFor(db, FILE, "alpha\n", 1000)) });
    const { dependencies, kv, askSelectStringDialogue } = scanDependencies(db, new Map([[FILE, "omega\n"]]));

    await expect(checkIncompleteDocuments(dependencies, false)).resolves.toBe(true);
    expect(askSelectStringDialogue).not.toHaveBeenCalled();
    expect(kv.get("checkIncompleteDocs")).toBe(true);

    await expect(checkIncompleteDocuments(dependencies, true)).resolves.toBe(true);
    expect(askSelectStringDialogue).toHaveBeenCalledOnce();
    expect(askSelectStringDialogue.mock.calls[0][0]).toContain(FILE);
  });

  it.each([
    ["missing", new Map<string, string>()],
    ["unreadable", "unreadable" as const],
  ])("does not record the scan as complete when the target is %s", async (_label, storageState) => {
    const db = openDatabase();
    await db.put({ _id: FILE, ...(await metaFor(db, FILE, "alpha\n", 1000)) });
    const storage = storageState === "unreadable" ? new Map([[FILE, "alpha\n"]]) : storageState;
    const { dependencies, kv, askSelectStringDialogue } = scanDependencies(db, storage);
    if (storageState === "unreadable") {
      dependencies.storageAccess.readHiddenFileBinary = async () => {
        throw new Error("EACCES");
      };
    }

    await expect(checkIncompleteDocuments(dependencies, storageState === "unreadable")).resolves.toBe(true);

    expect(askSelectStringDialogue).not.toHaveBeenCalled();
    expect(kv.has("checkIncompleteDocs")).toBe(false);
  });
});
