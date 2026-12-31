export * as Log from "@/sync/log";

const MAX_ENTRIES = 500;

export type Level = "debug" | "info" | "notice" | "error";

export interface Entry {
  readonly timestamp: number;
  readonly level: Level;
  readonly message: string;
}

export class Store {
  private readonly entries: Entry[] = [];
  private readonly listeners = new Set<() => void>();
  private verbose = false;

  setVerbose(verbose: boolean): void {
    this.verbose = verbose;
  }

  add(level: Level, message: string): void {
    if (level === "debug" && !this.verbose) return;
    this.entries.push({ timestamp: Date.now(), level, message });
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    for (const listener of this.listeners) listener();
  }

  list(): readonly Entry[] {
    return this.entries;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
