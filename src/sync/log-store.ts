import type { LogEntry, LogLevel } from "@/domain/types";

const MAX_LOG_ENTRIES = 500;

export class LogStore {
  private readonly entries: LogEntry[] = [];
  private readonly listeners = new Set<() => void>();
  private verbose = false;

  setVerbose(verbose: boolean): void {
    this.verbose = verbose;
  }

  add(message: string, level: LogLevel = "info"): void {
    if (level === "debug" && !this.verbose) return;
    this.entries.push({ timestamp: Date.now(), level, message });
    if (this.entries.length > MAX_LOG_ENTRIES) {
      this.entries.splice(0, this.entries.length - MAX_LOG_ENTRIES);
    }
    for (const listener of this.listeners) listener();
  }

  list(): readonly LogEntry[] {
    return this.entries;
  }

  clear(): void {
    this.entries.length = 0;
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
