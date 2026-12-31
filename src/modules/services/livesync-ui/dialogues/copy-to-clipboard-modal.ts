import { Modal, Notice, setIcon } from "@/deps.ts";
import type { App } from "@/deps.ts";
import { $msg as translateMessage } from "@/common/translation";

/** Shows a value for the user to copy; resolves `true` when acknowledged with 'Ok'. */
export class CopyToClipboardModal extends Modal {
  private result = false;
  private copyResetTimer?: number;
  private resolve?: (result: boolean) => void;

  constructor(
    app: App,
    private readonly title: string,
    private readonly value: string,
  ) {
    super(app);
  }

  openAndWait(): Promise<boolean> {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.open();
    });
  }

  override onOpen() {
    const { contentEl } = this;
    const name = this.title || "Data";
    this.titleEl.setText(`Your ${name} is ready to be copied`);
    contentEl.empty();
    const fieldId = "kagami-copy-value";
    const label = contentEl.createEl("label", {
      text: this.title || translateMessage("Data to Copy"),
      attr: { for: fieldId },
    });
    label.setCssStyles({ display: "block", marginBottom: "var(--size-4-2)" });
    const boxWrap = contentEl.createDiv({ cls: "kagami-code-box-wrap" });
    const textarea = boxWrap.createEl("textarea", {
      cls: "kagami-code-box kagami-code-box--with-action",
      attr: { id: fieldId, readonly: "", rows: "4", spellcheck: "false" },
    });
    textarea.value = this.value;
    textarea.setCssStyles({ resize: "none" });
    const copyButton = boxWrap.createEl("button", {
      cls: "clickable-icon kagami-code-copy-btn",
      attr: { type: "button", "aria-label": translateMessage("Copy") },
    });
    setIcon(copyButton, "copy");
    const note = contentEl.createDiv({
      cls: "kagami-status-note",
      attr: { role: "status", "aria-live": "polite" },
    });
    copyButton.addEventListener("click", () => {
      void navigator.clipboard.writeText(this.value).then(
        () => {
          setIcon(copyButton, "check");
          copyButton.addClass("is-copied");
          note.setText(`Your ${this.title || "data"} has been copied to the clipboard.`);
          if (this.copyResetTimer !== undefined) window.clearTimeout(this.copyResetTimer);
          this.copyResetTimer = window.setTimeout(() => {
            this.copyResetTimer = undefined;
            setIcon(copyButton, "copy");
            copyButton.removeClass("is-copied");
          }, 1500);
        },
        (error: unknown) => new Notice(`Could not copy to the clipboard: ${String(error)}`),
      );
    });

    const buttons = contentEl.createDiv({ cls: "modal-button-container" });
    buttons
      .createEl("button", { cls: "mod-cta", text: translateMessage("Ok"), attr: { type: "button" } })
      .addEventListener("click", () => {
        this.result = true;
        this.close();
      });
  }

  override onClose() {
    if (this.copyResetTimer !== undefined) {
      window.clearTimeout(this.copyResetTimer);
      this.copyResetTimer = undefined;
    }
    this.contentEl.empty();
    this.resolve?.(this.result);
    this.resolve = undefined;
  }
}

export function openCopyToClipboardModal(app: App, title: string, value: string): Promise<boolean> {
  return new CopyToClipboardModal(app, title, value).openAndWait();
}
