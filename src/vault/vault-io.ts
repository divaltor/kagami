import ignore from "ignore";
import type { Ignore } from "ignore";
import { TFile, normalizePath } from "@/deps";
import type { App } from "@/deps";
import { splitIgnorePatterns } from "@/domain/settings";
import type { KagamiSettings } from "@/domain/settings";
import type { LocalFileContent, LocalFilePayload } from "@/storage/local-db";
import { isPlainTextPath, isSafeVaultPath } from "@/storage/path-codec";

export interface VaultFileStat {
  readonly path: string;
  readonly ctime: number;
  readonly mtime: number;
  readonly size: number;
}

export interface VaultAdapter {
  readonly listFiles: () => VaultFileStat[];
  readonly readFile: (path: string) => Promise<LocalFilePayload | undefined>;
  readonly writeFile: (path: string, content: LocalFileContent, mtime: number, ctime: number) => Promise<void>;
  readonly deleteFile: (path: string) => Promise<void>;
  readonly isIgnored: (path: string, sizeBytes?: number) => Promise<boolean>;
  readonly isRecentSelfWrite: (path: string, mtime: number) => boolean;
  readonly clearSelfWrites: () => void;
}

const SELF_WRITE_TTL_MS = 10_000;

function toOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy.buffer;
}

export class ObsidianVaultIO implements VaultAdapter {
  private readonly selfWrites = new Map<string, { readonly mtime: number; readonly expiresAt: number }>();
  private ignoreRegexes: RegExp[] = [];
  private ignoreMatcher: Ignore | undefined;
  private maxSizeBytes = 0;

  constructor(
    private readonly app: App,
    private settings: KagamiSettings,
  ) {
    this.updateSettings(settings);
  }

  updateSettings(settings: KagamiSettings): void {
    this.settings = settings;
    this.maxSizeBytes = settings.syncMaxSizeInMB > 0 ? settings.syncMaxSizeInMB * 1024 * 1024 : 0;
    this.ignoreRegexes = [];
    for (const pattern of splitIgnorePatterns(settings.syncIgnoreRegEx)) {
      try {
        this.ignoreRegexes.push(new RegExp(pattern, "u"));
      } catch {
        continue;
      }
    }
    this.ignoreMatcher = undefined;
  }

  private async getIgnoreMatcher(): Promise<Ignore | undefined> {
    if (!this.settings.useIgnoreFiles) return undefined;
    if (this.ignoreMatcher !== undefined) return this.ignoreMatcher;
    const matcher = ignore();
    for (const name of this.settings.ignoreFiles.split(/\r?\n/u)) {
      const trimmed = name.trim();
      if (trimmed.length === 0) continue;
      if (await this.app.vault.adapter.exists(trimmed)) {
        const rules = await this.app.vault.adapter.read(trimmed);
        matcher.add(rules);
      }
    }
    this.ignoreMatcher = matcher;
    return matcher;
  }

  private isExcludedByStaticRules(path: string, sizeBytes?: number): boolean {
    if (!isSafeVaultPath(path)) return true;
    const { configDir } = this.app.vault;
    if (path === configDir || path.startsWith(`${configDir}/`)) return true;
    if (path.split("/").some((segment) => segment.startsWith("."))) return true;
    return this.maxSizeBytes > 0 && sizeBytes !== undefined && sizeBytes > this.maxSizeBytes;
  }

  async isIgnored(rawPath: string, sizeBytes?: number): Promise<boolean> {
    const path = normalizePath(rawPath);
    if (this.isExcludedByStaticRules(path, sizeBytes)) return true;
    if (this.ignoreRegexes.some((regex) => regex.test(path))) return true;
    const matcher = await this.getIgnoreMatcher();
    return matcher !== undefined && matcher.ignores(path);
  }

  private markSelfWrite(path: string, mtime: number): void {
    this.selfWrites.set(path, { mtime: Math.floor(mtime), expiresAt: Date.now() + SELF_WRITE_TTL_MS });
  }

  isRecentSelfWrite(path: string, mtime: number): boolean {
    const entry = this.selfWrites.get(path);
    if (entry === undefined) return false;
    if (Date.now() > entry.expiresAt) {
      this.selfWrites.delete(path);
      return false;
    }
    return Math.abs(entry.mtime - Math.floor(mtime)) <= 2000;
  }

  clearSelfWrites(): void {
    this.selfWrites.clear();
  }

  listFiles(): VaultFileStat[] {
    const files: VaultFileStat[] = [];
    for (const file of this.app.vault.getFiles()) {
      files.push({ path: file.path, ctime: file.stat.ctime, mtime: file.stat.mtime, size: file.stat.size });
    }
    return files;
  }

  async readFile(rawPath: string): Promise<LocalFilePayload | undefined> {
    const path = normalizePath(rawPath);
    const abstract = this.app.vault.getAbstractFileByPath(path);
    if (!(abstract instanceof TFile)) return undefined;
    const content: LocalFileContent = isPlainTextPath(path)
      ? { kind: "text", text: await this.app.vault.read(abstract) }
      : { kind: "binary", bytes: new Uint8Array(await this.app.vault.readBinary(abstract)) };
    return {
      path: abstract.path,
      ctime: abstract.stat.ctime,
      mtime: abstract.stat.mtime,
      size: abstract.stat.size,
      content,
    };
  }

  private async ensureParentFolders(filePath: string): Promise<void> {
    const parts = filePath.split("/").slice(0, -1);
    let current = "";
    for (const part of parts) {
      current = current.length === 0 ? part : `${current}/${part}`;
      if (this.app.vault.getAbstractFileByPath(current) === null) {
        try {
          await this.app.vault.createFolder(current);
        } catch {
          continue;
        }
      }
    }
  }

  async writeFile(rawPath: string, content: LocalFileContent, mtime: number, ctime: number): Promise<void> {
    const path = normalizePath(rawPath);
    if (!isSafeVaultPath(path)) throw new Error(`Refused unsafe vault path: ${path}`);
    await this.ensureParentFolders(path);
    const options = { mtime: Math.floor(mtime), ctime: Math.floor(ctime) };
    this.markSelfWrite(path, options.mtime);
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      await (content.kind === "text"
        ? this.app.vault.modify(existing, content.text, options)
        : this.app.vault.modifyBinary(existing, toOwnedArrayBuffer(content.bytes), options));
      return;
    }
    await (content.kind === "text"
      ? this.app.vault.create(path, content.text, options)
      : this.app.vault.createBinary(path, toOwnedArrayBuffer(content.bytes), options));
  }

  async deleteFile(rawPath: string): Promise<void> {
    const path = normalizePath(rawPath);
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (!(existing instanceof TFile)) return;
    this.markSelfWrite(path, existing.stat.mtime);
    await this.app.fileManager.trashFile(existing);
  }
}
