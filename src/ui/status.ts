import { ItemView } from "obsidian";
import type { WorkspaceLeaf } from "obsidian";
import type { Log } from "@/sync/log";
import type { Sync } from "@/sync/sync";

export * as Status from "@/ui/status";

export const LOG_VIEW_TYPE = "kagami-log";

export function label(state: Sync.State): string {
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

export class LogPane extends ItemView {
  constructor(
    leaf: WorkspaceLeaf,
    private readonly logs: Log.Store,
  ) {
    super(leaf);
  }

  override getViewType(): string {
    return LOG_VIEW_TYPE;
  }

  override getDisplayText(): string {
    return "Kagami log";
  }

  override getIcon(): string {
    return "scroll-text";
  }

  override async onOpen(): Promise<void> {
    this.render();
    this.register(
      this.logs.subscribe(() => {
        this.render();
      }),
    );
    await Promise.resolve();
  }

  private render(): void {
    this.contentEl.empty();
    const list = this.contentEl.createDiv({ cls: "kagami-log-list" });
    for (const entry of this.logs.list()) {
      const row = list.createDiv({ cls: `kagami-log-row kagami-log-row--${entry.level}` });
      row.setText(`[${new Date(entry.timestamp).toLocaleTimeString()}] [${entry.level}] ${entry.message}`);
    }
  }
}

export class GuardOverlay {
  private rootEl: HTMLDivElement | null = null;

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
    this.rootEl = null;
  }
}
