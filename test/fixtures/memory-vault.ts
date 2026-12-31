import type { LocalDb } from "@/storage/local-db";
import type { Vault } from "@/vault/vault";

export class MemoryVault implements Vault.Adapter {
  readonly files = new Map<string, LocalDb.File>();
  private readonly writeListeners = new Set<(path: string, content: LocalDb.Content) => void>();

  putText(path: string, text: string, mtime: number): void {
    this.files.set(path, {
      path,
      ctime: mtime,
      mtime,
      size: new TextEncoder().encode(text).byteLength,
      content: { kind: "text", text },
    });
  }

  async waitForWrite(path: string, match: (content: LocalDb.Content) => boolean): Promise<LocalDb.Content> {
    const existing = this.files.get(path);
    if (existing !== undefined && match(existing.content)) return existing.content;
    return await new Promise((resolve) => {
      const listener = (writtenPath: string, content: LocalDb.Content) => {
        if (writtenPath !== path || !match(content)) return;
        this.writeListeners.delete(listener);
        resolve(content);
      };
      this.writeListeners.add(listener);
    });
  }

  listFiles(): Vault.FileStat[] {
    return [...this.files.values()].map((f) => ({ path: f.path, ctime: f.ctime, mtime: f.mtime, size: f.size }));
  }

  async readFile(path: string): Promise<LocalDb.File | null> {
    return await Promise.resolve(this.files.get(path) ?? null);
  }

  async writeFile(path: string, content: LocalDb.Content, mtime: number, ctime: number): Promise<void> {
    const size = content.kind === "text" ? new TextEncoder().encode(content.text).byteLength : content.bytes.byteLength;
    this.files.set(path, { path, ctime, mtime, size, content });
    for (const listener of this.writeListeners) listener(path, content);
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
}
