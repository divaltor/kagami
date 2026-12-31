export type SyncGuardState =
  | { readonly status: "disabled" }
  | { readonly status: "armed"; readonly recentDeletes: readonly string[] }
  | { readonly status: "tripped"; readonly deletedPaths: readonly string[] }
  | { readonly status: "bypassed" };

export class SyncGuard {
  private state: SyncGuardState;

  constructor(
    private enabled: boolean,
    private minimumFiles: number,
    private readonly onTripped?: (deletedPaths: readonly string[]) => void,
  ) {
    this.state = enabled ? { status: "armed", recentDeletes: [] } : { status: "disabled" };
  }

  get currentState(): SyncGuardState {
    return this.state;
  }

  configure(enabled: boolean, minimumFiles: number): void {
    this.enabled = enabled;
    this.minimumFiles = Math.max(1, minimumFiles);
    if (!enabled) {
      this.state = { status: "disabled" };
    } else if (this.state.status === "disabled") {
      this.state = { status: "armed", recentDeletes: [] };
    }
  }

  recordDeletion(path: string): boolean {
    switch (this.state.status) {
      case "disabled":
      case "bypassed":
        return true;
      case "tripped":
        this.state = { status: "tripped", deletedPaths: [...this.state.deletedPaths, path] };
        return false;
      case "armed": {
        const next = [...this.state.recentDeletes, path];
        if (next.length >= this.minimumFiles) {
          this.state = { status: "tripped", deletedPaths: next };
          this.onTripped?.(next);
          return false;
        }
        this.state = { status: "armed", recentDeletes: next };
        return true;
      }
    }
  }

  bypass(): void {
    this.state = { status: "bypassed" };
  }

  reset(): void {
    this.state = this.enabled ? { status: "armed", recentDeletes: [] } : { status: "disabled" };
  }
}
