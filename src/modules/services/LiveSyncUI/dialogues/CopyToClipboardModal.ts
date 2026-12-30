import { type App, Modal, Notice, setIcon } from "@/deps.ts";
import { $msg as translateMessage } from "@/common/translation";

/** Shows a value for the user to copy; resolves `true` when acknowledged with 'Ok'. */
export class CopyToClipboardModal extends Modal {
  private result = false;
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
    contentEl.createEl("label", { text: this.title || translateMessage("Data to Copy") });
    const row = contentEl.createDiv({ cls: "op-flex" });
    const textarea = row.createEl("textarea", { attr: { readonly: "", rows: "4" } });
    textarea.value = this.value;
    textarea.setCssStyles({ resize: "none", flexGrow: "1" });
    const copyButton = row.createEl("button", { attr: { "aria-label": translateMessage("Copy") } });
    setIcon(copyButton, "copy");
    const note = contentEl.createDiv({
      cls: "op-info sls-hidden",
      text: `Your ${this.title || "data"} has been copied to the clipboard.`,
    });
    copyButton.addEventListener("click", () => {
      void navigator.clipboard.writeText(this.value).then(
        () => {
          setIcon(copyButton, "check");
          note.removeClass("sls-hidden");
        },
        (ex: unknown) => new Notice(`Could not copy to the clipboard: ${String(ex)}`),
      );
    });

    const buttons = contentEl.createDiv({ cls: "modal-button-container" });
    buttons.createEl("button", { cls: "mod-cta", text: translateMessage("Ok") }).addEventListener("click", () => {
      this.result = true;
      this.close();
    });
  }

  override onClose() {
    this.contentEl.empty();
    this.resolve?.(this.result);
    this.resolve = undefined;
  }
}

export function openCopyToClipboardModal(app: App, title: string, value: string): Promise<boolean> {
  return new CopyToClipboardModal(app, title, value).openAndWait();
}
