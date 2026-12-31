import ignore from "ignore";
import type { Ignore } from "ignore";
import { TFile, normalizePath } from "obsidian";
import type { App } from "obsidian";
import { Settings } from "@/domain/settings";
import type { LocalDb } from "@/storage/local-db";
import { PathCodec } from "@/storage/path-codec";

export * as Vault from "@/vault/vault";

const SELF_WRITE_TTL_MS = 10_000;
const MTIME_TOLERANCE_MS = 2000;

export interface FileStat {
  readonly path: string;
  readonly ctime: number;
  readonly mtime: number;
  readonly size: number;
}

export interface Adapter {
  readonly listFiles: () => FileStat[];
  readonly readFile: (path: string) => Promise<LocalDb.File | null>;
  readonly writeFile: (path: string, content: LocalDb.Content, mtime: number, ctime: number) => Promise<void>;
  readonly deleteFile: (path: string) => Promise<void>;
  readonly isIgnored: (path: string, sizeBytes: number) => Promise<boolean>;
  readonly isRecentSelfWrite: (path: string, mtime: number) => boolean;
}

export class Obsidian implements Adapter {
  private readonly selfWrites = new Map<string, { readonly mtime: number; readonly expiresAt: number }>();
  private settings: Settings.Info;
  private ignoreRegexes: RegExp[] = [];
  private ignoreMatcher: Promise<Ignore> | null = null;

  constructor(
    private readonly app: App,
    settings: Settings.Info,
  ) {
    this.settings = settings;
    this.configure(settings);
  }

  configure(settings: Settings.Info): void {
    this.settings = settings;
    this.ignoreRegexes = Settings.ignorePatterns(settings).flatMap((pattern) => {
      try {
        return [new RegExp(pattern, "u")];
      } catch {
        return [];
      }
    });
    this.ignoreMatcher = null;
  }

  async isIgnored(rawPath: string, sizeBytes: number): Promise<boolean> {
    const path = normalizePath(rawPath);
    if (this.isExcludedByStaticRules(path, sizeBytes)) return true;
    if (this.ignoreRegexes.some((regex) => regex.test(path))) return true;
    if (!this.settings.useIgnoreFiles) return false;
    this.ignoreMatcher ??= this.loadIgnoreFiles();
    const matcher = await this.ignoreMatcher;
    return matcher.ignores(path);
  }

  isRecentSelfWrite(path: string, mtime: number): boolean {
    const entry = this.selfWrites.get(path);
    if (entry === undefined) return false;
    if (Date.now() > entry.expiresAt) {
      this.selfWrites.delete(path);
      return false;
    }
    return Math.abs(entry.mtime - Math.floor(mtime)) <= MTIME_TOLERANCE_MS;
  }

  listFiles(): FileStat[] {
    return this.app.vault
      .getFiles()
      .map((file) => ({ path: file.path, ctime: file.stat.ctime, mtime: file.stat.mtime, size: file.stat.size }));
  }

  async readFile(rawPath: string): Promise<LocalDb.File | null> {
    const file = this.app.vault.getAbstractFileByPath(normalizePath(rawPath));
    if (!(file instanceof TFile)) return null;
    const content: LocalDb.Content = PathCodec.isPlainText(file.path)
      ? { kind: "text", text: await this.app.vault.read(file) }
      : { kind: "binary", bytes: new Uint8Array(await this.app.vault.readBinary(file)) };
    return { path: file.path, ctime: file.stat.ctime, mtime: file.stat.mtime, size: file.stat.size, content };
  }

  async writeFile(rawPath: string, content: LocalDb.Content, mtime: number, ctime: number): Promise<void> {
    const path = normalizePath(rawPath);
    if (!PathCodec.isSafe(path)) throw new Error(`Refused unsafe vault path: ${path}`);
    await this.ensureParentFolders(path);
    const options = { mtime: Math.floor(mtime), ctime: Math.floor(ctime) };
    this.selfWrites.set(path, { mtime: options.mtime, expiresAt: Date.now() + SELF_WRITE_TTL_MS });
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      await (content.kind === "text"
        ? this.app.vault.modify(existing, content.text, options)
        : this.app.vault.modifyBinary(existing, ownedBuffer(content.bytes), options));
      return;
    }
    await (content.kind === "text"
      ? this.app.vault.create(path, content.text, options)
      : this.app.vault.createBinary(path, ownedBuffer(content.bytes), options));
  }

  async deleteFile(rawPath: string): Promise<void> {
    const path = normalizePath(rawPath);
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (!(existing instanceof TFile)) return;
    this.selfWrites.set(path, { mtime: existing.stat.mtime, expiresAt: Date.now() + SELF_WRITE_TTL_MS });
    await this.app.fileManager.trashFile(existing);
  }

  private isExcludedByStaticRules(path: string, sizeBytes: number): boolean {
    if (!PathCodec.isSafe(path)) return true;
    const configDir = this.app.vault.configDir;
    if (path === configDir || path.startsWith(`${configDir}/`)) return true;
    if (path.split("/").some((segment) => segment.startsWith("."))) return true;
    const maxBytes = this.settings.syncMaxSizeInMB * 1024 * 1024;
    return maxBytes > 0 && sizeBytes > maxBytes;
  }

  private async loadIgnoreFiles(): Promise<Ignore> {
    const matcher = ignore();
    const names = this.settings.ignoreFiles
      .split(/\r?\n/u)
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
    for (const name of names) {
      if (await this.app.vault.adapter.exists(name)) matcher.add(await this.app.vault.adapter.read(name));
    }
    return matcher;
  }

  private async ensureParentFolders(filePath: string): Promise<void> {
    const parts = filePath.split("/").slice(0, -1);
    for (let depth = 1; depth <= parts.length; depth++) {
      const folder = parts.slice(0, depth).join("/");
      if (this.app.vault.getAbstractFileByPath(folder) === null) {
        try {
          await this.app.vault.createFolder(folder);
        } catch {
          continue;
        }
      }
    }
  }
}

function ownedBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy.buffer;
}
