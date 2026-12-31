import type { App } from "@/deps";
import { Component, Modal, Platform } from "@/deps";
import { attachPasswordToggle } from "@/modules/core-obsidian/ui/dialogs";

export abstract class SetupFormModal<T> extends Modal {
  protected readonly lifetime = new Component();
  protected running = false;
  protected closed = false;
  protected readonly cancellation = new AbortController();
  private settled = false;

  constructor(
    app: App,
    private readonly resolve: (result: T | "cancelled") => void,
  ) {
    super(app);
  }

  protected finish(result: T): void {
    if (this.closed) return;
    this.settled = true;
    this.resolve(result);
    this.close();
  }

  protected field(
    form: HTMLElement,
    name: string,
    value: string,
    type = "text",
    autocomplete = "off",
    validate: (value: string) => string = () => "",
  ): HTMLInputElement {
    const label = form.createEl("label", { cls: "setting-item kagami-form-row" });
    const info = label.createDiv({ cls: "setting-item-info" });
    info.createDiv({ text: name, cls: "setting-item-name" });
    const error = info.createDiv({ cls: "setting-item-description mod-warning", attr: { "aria-live": "polite" } });
    const control = label.createDiv({ cls: "setting-item-control" });
    const input = control.createEl("input", { type, value, attr: { autocomplete, spellcheck: "false" } });
    if (type === "password") {
      attachPasswordToggle(input, name, this.lifetime);
    }
    let dirty = false;
    const check = () => {
      const message = validate(input.value);
      error.setText(message);
      input.setAttr("aria-invalid", String(Boolean(message)));
      return !message;
    };
    this.lifetime.registerDomEvent(input, "blur", (event) => {
      if (dirty || !event.isTrusted) check();
    });
    this.lifetime.registerDomEvent(input, "input", () => {
      dirty = true;
      if (error.textContent) check();
    });
    return input;
  }

  protected focus(input: HTMLInputElement): void {
    if (!Platform.isMobile) input.focus();
  }

  override onOpen(): void {
    this.lifetime.load();
  }

  override onClose(): void {
    this.closed = true;
    this.cancellation.abort();
    this.lifetime.unload();
    this.contentEl.empty();
    if (!this.settled) {
      this.settled = true;
      this.resolve("cancelled");
    }
  }
}
