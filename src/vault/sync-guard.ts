export * as SyncGuard from "@/vault/sync-guard";

export type State =
  | { readonly status: "disabled" }
  | { readonly status: "armed"; readonly recentDeletes: readonly string[] }
  | { readonly status: "tripped"; readonly deletedPaths: readonly string[] }
  | { readonly status: "bypassed" };

export interface Config {
  readonly enabled: boolean;
  readonly minimumFiles: number;
}

export class Guard {
  private config: Config;
  private current: State;

  constructor(
    config: Config,
    private readonly onTripped: (deletedPaths: readonly string[]) => void,
  ) {
    this.config = config;
    this.current = initial(config);
  }

  get state(): State {
    return this.current;
  }

  configure(next: Config): void {
    this.config = next;
    if (!next.enabled) this.current = { status: "disabled" };
    else if (this.current.status === "disabled") this.current = initial(next);
  }

  recordDeletion(path: string): boolean {
    switch (this.current.status) {
      case "disabled":
      case "bypassed":
        return true;
      case "tripped":
        this.current = { status: "tripped", deletedPaths: [...this.current.deletedPaths, path] };
        return false;
      case "armed": {
        const recentDeletes = [...this.current.recentDeletes, path];
        if (recentDeletes.length < Math.max(1, this.config.minimumFiles)) {
          this.current = { status: "armed", recentDeletes };
          return true;
        }
        this.current = { status: "tripped", deletedPaths: recentDeletes };
        this.onTripped(recentDeletes);
        return false;
      }
    }
  }

  bypass(): void {
    this.current = { status: "bypassed" };
  }

  reset(): void {
    this.current = initial(this.config);
  }
}

function initial(config: Config): State {
  return config.enabled ? { status: "armed", recentDeletes: [] } : { status: "disabled" };
}
