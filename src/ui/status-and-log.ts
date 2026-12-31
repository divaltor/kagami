import { ItemView } from "@/deps";
import type { WorkspaceLeaf } from "@/deps";
import type { SyncState } from "@/domain/types";
import type { LogStore } from "@/sync/log-store";

export const VIEW_TYPE_KAGAMI_LOG = "kagami-log";

export function formatSyncStateLabel(state: SyncState): string {
  switch (state.status) {
    case "unconfigured":
      return "Kagami: Not configured";
    case "idle":
      return "Kagami: Idle";
    case "syncing":
      return `Kagami: Syncing ↑${state.sent} ↓${state.received}`;
    case "live":
      return `Kagami: Live ↑${state.sent} ↓${state.received}`;
    case "paused":
      return `Kagami: Paused (${state.reason})`;
    case "error":
      return `Kagami: Error (${state.error.kind})`;
  }
}

export class LogPaneView extends ItemView {
  private unsubscribe: (() => void) | undefined;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly logs: LogStore,
  ) {
    super(leaf);
  }

  override getViewType(): string {
    return VIEW_TYPE_KAGAMI_LOG;
  }

  override getDisplayText(): string {
    return "Kagami log";
  }

  override getIcon(): string {
    return "scroll-text";
  }

  override async onOpen(): Promise<void> {
    this.render();
    this.unsubscribe = this.logs.subscribe(() => {
      this.render();
    });
    await Promise.resolve();
  }

  override async onClose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    await Promise.resolve();
  }

  private render(): void {
    const container = this.contentEl;
    container.empty();
    const list = container.createDiv({ cls: "kagami-log-list" });
    for (const entry of this.logs.list()) {
      const row = list.createDiv({ cls: `kagami-log-row kagami-log-row--${entry.level}` });
      const time = new Date(entry.timestamp).toLocaleTimeString();
      row.setText(`[${time}] [${entry.level}] ${entry.message}`);
    }
  }
}

export class SyncGuardOverlay {
  private rootEl: HTMLDivElement | undefined;

  constructor(
    private readonly hostEl: HTMLElement,
    private readonly onBypass: () => void,
  ) {}

  show(deletedCount: number): void {
    this.hide();
    const root = this.hostEl.createDiv({ cls: "kagami-sync-guard-overlay" });
    const card = root.createDiv({ cls: "kagami-sync-guard-card" });
    card.createEl("h3", { text: "SyncGuard paused synchronisation" });
    card.createEl("p", {
      text: `${deletedCount} file deletions were detected in one burst. Verify your vault before continuing.`,
    });
    const actions = card.createDiv({ cls: "modal-button-container" });
    actions
      .createEl("button", { text: "Dismiss (keep paused)", attr: { type: "button" } })
      .addEventListener("click", () => {
        this.hide();
      });
    actions
      .createEl("button", { text: "Allow deletions & resume", cls: "mod-warning", attr: { type: "button" } })
      .addEventListener("click", () => {
        this.hide();
        this.onBypass();
      });
    this.rootEl = root;
  }

  hide(): void {
    this.rootEl?.remove();
    this.rootEl = undefined;
  }
}
