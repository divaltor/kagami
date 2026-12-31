import type { LocalDb } from "@/storage/local-db";
import type { Vault } from "@/vault/vault";

export class MemoryVault implements Vault.Adapter {
  readonly files = new Map<string, LocalDb.File>();

  putText(path: string, text: string, mtime: number): void {
    this.files.set(path, {
      path,
      ctime: mtime,
      mtime,
      size: new TextEncoder().encode(text).byteLength,
      content: { kind: "text", text },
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
