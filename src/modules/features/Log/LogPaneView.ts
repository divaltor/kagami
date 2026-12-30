import type { WorkspaceLeaf } from "@/deps.ts";
import { ItemView } from "@/deps.ts";
import type ObsidianLiveSyncPlugin from "@/main.ts";
import { $msg } from "@/common/translation";
import { logMessages } from "@vrtmrz/livesync-commonlib/compat/mock_and_interop/stores";
import { reactive } from "octagonal-wheels/dataobject/reactive";
import type { ReactiveInstance } from "octagonal-wheels/dataobject/reactive";
import { Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";

export const VIEW_TYPE_LOG = "log-log";

//Log view
export class LogPaneView extends ItemView {
  plugin: ObsidianLiveSyncPlugin;
  override icon = "view-log";
  title: string = "";
  override navigation = false;

  private wrapRight = false;
  private autoScroll = true;
  private suspended = false;
  private logEl?: HTMLDivElement;
  private scrollTimer?: number;
  private unsubscribe?: () => void;

  override getIcon(): string {
    return "view-log";
  }

  constructor(leaf: WorkspaceLeaf, plugin: ObsidianLiveSyncPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() {
    return VIEW_TYPE_LOG;
  }

  getDisplayText() {
    // TODO: This function is not reactive and does not update the title based on the current language
    return $msg("logPane.title");
  }

  override async onOpen() {
    await super.onOpen();
    this.dispose();
    const root = this.contentEl;
    root.empty();
    const pane = root.createDiv({ cls: "logpane kagami-log-pane" });
    const row = pane.createDiv({ cls: "control kagami-toolbar" });
    const toggle = (text: string, checked: boolean, onChange: (checked: boolean) => void) => {
      const label = row.createEl("label", { cls: "kagami-check-label" });
      const input = label.createEl("input", { attr: { type: "checkbox" } });
      input.checked = checked;
      input.addEventListener("change", () => onChange(input.checked));
      label.createSpan({ text });
    };
    toggle($msg("logPane.wrap"), this.wrapRight, (checked) => {
      this.wrapRight = checked;
      this.logEl?.querySelectorAll("pre").forEach((pre) => this.applyWrap(pre));
    });
    toggle($msg("logPane.autoScroll"), this.autoScroll, (checked) => (this.autoScroll = checked));
    toggle($msg("logPane.pause"), this.suspended, (checked) => (this.suspended = checked));
    row
      .createEl("button", { text: $msg("Close"), attr: { type: "button" } })
      .addEventListener("click", () => this.leaf.detach());

    this.logEl = pane.createDiv({ cls: "log kagami-log-output" });

    const source = reactive(() => logMessages.value);
    const onChanged = (logs: Pick<ReactiveInstance<string[]>, "value">) => this.updateLog(logs.value);
    onChanged(source);
    source.onChanged(onChanged);
    this.unsubscribe = () => source.offChanged(onChanged);
    Logger($msg("logPane.logWindowOpened"));
  }

  override async onClose() {
    await super.onClose();
    this.dispose();
    this.contentEl.empty();
  }

  private dispose() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.scrollTimer !== undefined) window.clearTimeout(this.scrollTimer);
    this.scrollTimer = undefined;
    this.logEl = undefined;
  }

  private applyWrap(pre: HTMLElement) {
    pre.setCssStyles(
      this.wrapRight
        ? { margin: "0", wordBreak: "break-all", width: "100%", maxWidth: "100%", whiteSpace: "normal" }
        : { margin: "0", wordBreak: "", width: "", maxWidth: "", whiteSpace: "" },
    );
  }

  private updateLog(messages: string[]) {
    const logEl = this.logEl;
    if (!logEl || this.suspended) return;
    logEl.empty();
    if (messages.length === 0) {
      logEl.createDiv({ cls: "kagami-empty-state", text: "No log entries yet." });
      return;
    }
    for (const line of messages) this.applyWrap(logEl.createEl("pre", { text: line }));
    if (!this.autoScroll) return;
    if (this.scrollTimer !== undefined) window.clearTimeout(this.scrollTimer);
    this.scrollTimer = window.setTimeout(() => {
      this.scrollTimer = undefined;
      logEl.scrollTop = logEl.scrollHeight;
    }, 10);
  }
}
