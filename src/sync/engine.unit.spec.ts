import { describe, expect, it } from "bun:test";
import MemoryAdapter from "pouchdb-adapter-memory";
import { parseSettings } from "@/domain/settings";
import type { CouchDoc, SyncState, VaultEvent } from "@/domain/types";
import { LocalDB } from "@/storage/local-db";
import type { LocalDbConfig, LocalFileContent, LocalFilePayload } from "@/storage/local-db";
import { PouchDB } from "@/storage/pouchdb";
import { VaultEventQueue } from "@/vault/event-queue";
import { SyncGuard } from "@/vault/sync-guard";
import type { VaultAdapter, VaultFileStat } from "@/vault/vault-io";
import { ConflictResolver } from "./conflicts";
import { SyncEngine } from "./engine";
import { LogStore } from "./log-store";

PouchDB.plugin(MemoryAdapter);

let seq = 0;

function openMemoryPouch(name: string): PouchDB.Database<CouchDoc> {
  seq++;
  return new PouchDB<CouchDoc>(`${name}-${seq}-${Math.random().toString(36).slice(2)}`, { adapter: "memory" });
}

class InMemoryVault implements VaultAdapter {
  readonly files = new Map<string, LocalFilePayload>();
  clearedCount = 0;

  putText(path: string, text: string, mtime: number): void {
    this.files.set(path, {
      path,
      ctime: mtime,
      mtime,
      size: new TextEncoder().encode(text).byteLength,
      content: { kind: "text", text },
    });
  }

  listFiles(): VaultFileStat[] {
    return [...this.files.values()].map((f) => ({ path: f.path, ctime: f.ctime, mtime: f.mtime, size: f.size }));
  }

  async readFile(path: string): Promise<LocalFilePayload | undefined> {
    return await Promise.resolve(this.files.get(path));
  }

  async writeFile(path: string, content: LocalFileContent, mtime: number, ctime: number): Promise<void> {
    const size = content.kind === "text" ? new TextEncoder().encode(content.text).byteLength : content.bytes.byteLength;
    this.files.set(path, { path, ctime, mtime, size, content });
    await Promise.resolve();
  }

  async deleteFile(path: string): Promise<void> {
    this.files.delete(path);
    await Promise.resolve();
  }

  async isIgnored(_path: string): Promise<boolean> {
    return await Promise.resolve(false);
  }

  isRecentSelfWrite(): boolean {
    return false;
  }

  clearSelfWrites(): void {
    this.clearedCount++;
  }
}

const PLAIN_CFG: LocalDbConfig = {
  encryption: { kind: "none" },
  caseSensitive: false,
  maxPieceSize: 1024,
  minChunkSize: 20,
};

async function createConflictedPair(
  dbA: LocalDB,
  dbB: LocalDB,
  baseText: string,
  textA: string,
  textB: string,
  mtimeA: number,
  mtimeB: number,
): Promise<string> {
  const base = await dbA.putFile(
    { path: "shared.md", ctime: 1000, mtime: 1000, size: baseText.length, content: { kind: "text", text: baseText } },
    PLAIN_CFG,
  );
  await dbA.pouch.replicate.to(dbB.pouch);
  await dbA.putFile(
    { path: "shared.md", ctime: 1000, mtime: mtimeA, size: textA.length, content: { kind: "text", text: textA } },
    PLAIN_CFG,
  );
  await dbB.putFile(
    { path: "shared.md", ctime: 1000, mtime: mtimeB, size: textB.length, content: { kind: "text", text: textB } },
    PLAIN_CFG,
  );
  await dbB.pouch.replicate.to(dbA.pouch);
  return base.id;
}

describe("VaultEventQueue and SyncGuard invariants", () => {
  it("coalesces duplicate path mutations and splits renames into delete plus upsert", async () => {
    const delivered: VaultEvent[] = [];
    const scheduled: (() => void)[] = [];
    let cancelledCount = 0;
    const queue = new VaultEventQueue(
      async (event) => {
        delivered.push(event);
        await Promise.resolve();
      },
      (task) => {
        scheduled.push(task);
        return () => {
          cancelledCount++;
        };
      },
      100,
    );

    queue.enqueue({ kind: "upsert", path: "a.md" });
    queue.enqueue({ kind: "upsert", path: "a.md" });
    queue.enqueue({ kind: "rename", oldPath: "b.md", newPath: "c.md" });
    expect(scheduled).toHaveLength(3);
    expect(cancelledCount).toBe(2);

    await queue.flush();
    expect(delivered).toEqual([
      { kind: "upsert", path: "a.md" },
      { kind: "delete", path: "b.md" },
      { kind: "upsert", path: "c.md" },
    ]);
  });

  it("trips SyncGuard at the configured threshold and allows deletions only after bypass or reset", () => {
    const trippedBatches: (readonly string[])[] = [];
    const guard = new SyncGuard(true, 3, (paths) => {
      trippedBatches.push(paths);
    });

    expect(guard.recordDeletion("1.md")).toBe(true);
    expect(guard.recordDeletion("2.md")).toBe(true);
    expect(guard.recordDeletion("3.md")).toBe(false);
    expect(guard.currentState).toEqual({ status: "tripped", deletedPaths: ["1.md", "2.md", "3.md"] });
    expect(trippedBatches).toEqual([["1.md", "2.md", "3.md"]]);

    expect(guard.recordDeletion("4.md")).toBe(false);
    guard.bypass();
    expect(guard.recordDeletion("5.md")).toBe(true);
    guard.reset();
    expect(guard.currentState).toEqual({ status: "armed", recentDeletes: [] });
  });
});

describe("ConflictResolver and SyncEngine end-to-end workflows", () => {
  it("auto-merges non-overlapping concurrent edits using their common ancestor revision", async () => {
    const dbA = new LocalDB(openMemoryPouch("merge-a"));
    const dbB = new LocalDB(openMemoryPouch("merge-b"));
    try {
      const base = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\n";
      const localEdit = "Line 1 edited by A\nLine 2\nLine 3\nLine 4\nLine 5\n";
      const remoteEdit = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5 edited by B\n";
      const docId = await createConflictedPair(dbA, dbB, base, localEdit, remoteEdit, 2000, 3000);

      let promptCount = 0;
      const resolver = new ConflictResolver(dbA, async () => {
        promptCount++;
        return await Promise.resolve({ kind: "cancel" });
      });

      const result = await resolver.resolveIfConflicted(docId, "auto-merge", PLAIN_CFG);
      expect(promptCount).toBe(0);
      expect(result.status).toBe("resolved");
      if (result.status !== "resolved") return;
      expect(result.winningText).toBe("Line 1 edited by A\nLine 2\nLine 3\nLine 4\nLine 5 edited by B\n");
      expect(await dbA.listConflictedNotes()).toEqual([]);
    } finally {
      await dbA.destroy();
      await dbB.destroy();
    }
  });

  it("prompts interactively under ask policy and applies keep-both without losing either revision", async () => {
    const dbA = new LocalDB(openMemoryPouch("ask-a"));
    const dbB = new LocalDB(openMemoryPouch("ask-b"));
    try {
      const docId = await createConflictedPair(dbA, dbB, "seed", "local body", "remote body", 2000, 3000);
      const resolver = new ConflictResolver(
        dbA,
        async (ctx) =>
          await Promise.resolve({
            kind: "keep-both" as const,
            content: `${ctx.localText ?? ""}\n---\n${ctx.remoteText ?? ""}`,
          }),
      );

      const result = await resolver.resolveIfConflicted(docId, "ask", PLAIN_CFG);
      expect(result.status).toBe("resolved");
      const note = await dbA.getNoteById(docId, true);
      expect(note?._conflicts).toBeUndefined();
      if (note === undefined) return;
      const content = await dbA.readNoteContent(note);
      expect(content.kind).toBe("text");
      if (content.kind !== "text") return;
      expect(content.text).toContain("local body");
      expect(content.text).toContain("remote body");
    } finally {
      await dbA.destroy();
      await dbB.destroy();
    }
  });

  it("scans vault changes into LocalDB, reflects newer DB notes into the vault, and trips SyncGuard on bulk deletes", async () => {
    const db = new LocalDB(openMemoryPouch("engine-db"));
    const vault = new InMemoryVault();
    const states: SyncState[] = [];
    const guardTrips: (readonly string[])[] = [];
    const settings = parseSettings({
      isConfigured: true,
      couchDB_URI: "https://couch.example.test",
      couchDB_DBNAME: "vault",
      encrypt: false,
      syncMode: "manual",
      syncGuardEnabled: true,
      syncGuardMinimumFiles: 2,
    });

    const notices: string[] = [];
    let cancelledTimers = 0;
    const engine = new SyncEngine(
      {
        db,
        vault,
        logs: new LogStore(),
        deviceId: "dev-test",
        promptConflict: async () => await Promise.resolve({ kind: "cancel" }),
        onSyncGuardTripped: (paths) => {
          guardTrips.push(paths);
        },
        onStateChange: (state) => {
          states.push(state);
        },
        onNotice: (message) => {
          notices.push(message);
        },
        scheduleTimeout: () => () => {
          cancelledTimers++;
        },
        scheduleInterval: () => () => {
          cancelledTimers++;
        },
      },
      settings,
    );

    try {
      await engine.applySettings(settings);
      expect(engine.currentState).toEqual({ status: "idle" });

      vault.putText("Local.md", "from local vault", 10_000);
      await db.putFile(
        {
          path: "Remote.md",
          ctime: 12_000,
          mtime: 12_000,
          size: 17,
          content: { kind: "text", text: "from remote store" },
        },
        PLAIN_CFG,
      );

      const scan = await engine.scanVault();
      expect(scan).toEqual({ uploaded: 1, reflected: 1 });
      expect(vault.files.get("Remote.md")?.content).toEqual({ kind: "text", text: "from remote store" });
      expect(await db.getNoteByPath("Local.md", PLAIN_CFG)).toBeDefined();

      engine.enqueueVaultEvent({ kind: "delete", path: "Local.md" });
      engine.enqueueVaultEvent({ kind: "delete", path: "Remote.md" });
      await engine.flushPendingVaultEvents();

      expect(guardTrips).toEqual([["Local.md", "Remote.md"]]);
      expect(engine.currentState).toEqual({ status: "paused", reason: "sync-guard" });
      expect(states.length).toBeGreaterThan(0);
      expect(notices).toEqual([]);
      expect(cancelledTimers).toBe(2);
    } finally {
      await engine.dispose();
      await db.destroy();
    }
  });
});
