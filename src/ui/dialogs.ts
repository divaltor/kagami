import { Component, Modal, Notice, setIcon } from "obsidian";
import type { App } from "obsidian";

export * as Dialogs from "@/ui/dialogs";

const BUTTON_TYPE = "button";
const ACTIONS_CLASS = "modal-button-container";
const DESCRIPTION_CLASS = "setting-item-description";
const COPY_FEEDBACK_MS = 1500;

type CopyState =
  | { readonly status: "idle" }
  | { readonly status: "copying" }
  | { readonly status: "copied"; readonly timerId: number }
  | { readonly status: "closed" };

export function passwordToggle(inputEl: HTMLInputElement, label: string, lifetime: Component): HTMLButtonElement {
  const parent = inputEl.parentElement;
  if (parent === null) throw new Error("Password input must be attached before adding a visibility toggle.");
  const wrapper = parent.createDiv({ cls: "kagami-password-wrap" });
  inputEl.before(wrapper);
  wrapper.append(inputEl);

  const toggleBtn = wrapper.createEl("button", {
    cls: "clickable-icon kagami-password-toggle",
    attr: { type: BUTTON_TYPE, "aria-label": `Show ${label}`, "aria-pressed": "false" },
  });
  setIcon(toggleBtn, "eye");
  lifetime.registerDomEvent(toggleBtn, "click", () => {
    const revealed = inputEl.type === "password";
    inputEl.type = revealed ? "text" : "password";
    setIcon(toggleBtn, revealed ? "eye-off" : "eye");
    toggleBtn.setAttr("aria-label", `${revealed ? "Hide" : "Show"} ${label}`);
    toggleBtn.setAttr("aria-pressed", revealed ? "true" : "false");
  });
  return toggleBtn;
}

export async function confirm(
  app: App,
  options: { readonly title: string; readonly message: string; readonly action: string; readonly destructive: boolean },
): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const modal = new Modal(app);
    let confirmed = false;
    modal.setTitle(options.title);
    modal.contentEl.createEl("p", { cls: DESCRIPTION_CLASS, text: options.message });
    const actions = modal.contentEl.createDiv({ cls: ACTIONS_CLASS });
    actions.createEl("button", { text: "Cancel", attr: { type: BUTTON_TYPE } }).addEventListener("click", () => {
      modal.close();
    });
    actions
      .createEl("button", {
        text: options.action,
        cls: options.destructive ? "mod-warning" : "mod-cta",
        attr: { type: BUTTON_TYPE },
      })
      .addEventListener("click", () => {
        confirmed = true;
        modal.close();
      });
    modal.onClose = () => {
      resolve(confirmed);
    };
    modal.open();
  });
}

export async function prompt(
  app: App,
  options: {
    readonly title: string;
    readonly description: string;
    readonly placeholder: string;
    readonly secret: boolean;
  },
): Promise<string | null> {
  return await new Promise<string | null>((resolve) => {
    const modal = new Modal(app);
    const lifetime = new Component();
    let answer: string | null = null;
    lifetime.load();
    modal.setTitle(options.title);
    if (options.description.length > 0) {
      modal.contentEl.createEl("p", { cls: DESCRIPTION_CLASS, text: options.description });
    }
    const input = mountPromptForm(modal, options, lifetime, (value) => {
      answer = value;
    });
    modal.onClose = () => {
      lifetime.unload();
      resolve(answer);
    };
    modal.open();
    input.focus();
  });
}

export function showCode(
  app: App,
  options: { readonly title: string; readonly description: string; readonly code: string },
): void {
  const modal = new Modal(app);
  let state: CopyState = { status: "idle" };
  const transition = (next: CopyState): void => {
    if (state.status === "closed") return;
    if (state.status === "copied") window.clearTimeout(state.timerId);
    state = next;
  };
  modal.setTitle(options.title);
  modal.contentEl.createEl("p", { cls: DESCRIPTION_CLASS, text: options.description });

  const boxWrap = modal.contentEl.createDiv({ cls: "kagami-code-box-wrap" });
  boxWrap.createEl("textarea", {
    cls: "kagami-code-box kagami-code-box--with-action",
    attr: { readonly: "", rows: "3", "aria-label": options.title, spellcheck: "false" },
    text: options.code,
  });
  const copyBtn = boxWrap.createEl("button", {
    cls: "clickable-icon kagami-code-copy-btn",
    attr: { type: BUTTON_TYPE, "aria-label": `Copy ${options.title}` },
  });
  setIcon(copyBtn, "copy");
  const status = modal.contentEl.createEl("p", {
    cls: "kagami-status-note",
    attr: { role: "status", "aria-live": "polite" },
  });

  const copy = async () => {
    transition({ status: "copying" });
    try {
      await navigator.clipboard.writeText(options.code);
    } catch (cause) {
      if (state.status === "closed") return;
      transition({ status: "idle" });
      new Notice(`Could not copy to clipboard: ${String(cause)}`);
      return;
    }
    if (state.status === "closed") return;
    setIcon(copyBtn, "check");
    copyBtn.addClass("is-copied");
    status.setText("Copied to clipboard.");
    const timerId = window.setTimeout(() => {
      transition({ status: "idle" });
      setIcon(copyBtn, "copy");
      copyBtn.removeClass("is-copied");
    }, COPY_FEEDBACK_MS);
    transition({ status: "copied", timerId });
  };
  copyBtn.addEventListener("click", () => {
    if (state.status === "copying" || state.status === "closed") return;
    void copy();
  });

  addCloseButton(modal);
  modal.onClose = () => {
    transition({ status: "closed" });
  };
  modal.open();
}

export function showQr(
  app: App,
  options: { readonly title: string; readonly description: string; readonly svg: string },
): void {
  const modal = new Modal(app);
  modal.modalEl.addClass("kagami-qr-modal");
  modal.setTitle(options.title);
  modal.contentEl.createEl("p", { cls: DESCRIPTION_CLASS, text: options.description });
  const container = modal.contentEl.createDiv({ cls: "kagami-qr-container" });
  const svg = new DOMParser().parseFromString(options.svg, "image/svg+xml").documentElement;
  if (svg.tagName.toLowerCase() === "svg") container.append(activeDocument.importNode(svg, true));
  modal.open();
}

function mountPromptForm(
  modal: Modal,
  options: { readonly title: string; readonly placeholder: string; readonly secret: boolean },
  lifetime: Component,
  submit: (value: string) => void,
): HTMLInputElement {
  const form = modal.contentEl.createEl("form", { cls: "kagami-prompt-form" });
  const input = form.createEl("input", {
    cls: "kagami-prompt-input",
    attr: { type: options.secret ? "password" : "text", placeholder: options.placeholder },
  });
  if (options.secret) passwordToggle(input, options.title, lifetime);
  const actions = form.createDiv({ cls: ACTIONS_CLASS });
  actions.createEl("button", { text: "Cancel", attr: { type: BUTTON_TYPE } }).addEventListener("click", () => {
    modal.close();
  });
  actions.createEl("button", { text: "Confirm", cls: "mod-cta", attr: { type: "submit" } });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit(input.value);
    modal.close();
  });
  return input;
}

function addCloseButton(modal: Modal): void {
  modal.contentEl
    .createDiv({ cls: ACTIONS_CLASS })
    .createEl("button", { cls: "mod-cta", text: "Close", attr: { type: BUTTON_TYPE } })
    .addEventListener("click", () => {
      modal.close();
    });
}
