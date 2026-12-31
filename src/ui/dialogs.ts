import { Component, Modal, Notice, setIcon } from "@/deps";
import type { App } from "@/deps";

const BUTTON_TYPE = "button";
const ACTIONS_CLASS = "modal-button-container";
const DESCRIPTION_CLASS = "setting-item-description";

export function attachPasswordToggle(inputEl: HTMLInputElement, label: string, lifetime: Component): HTMLButtonElement {
  const parent = inputEl.parentElement;
  if (parent === null) {
    throw new Error("Password input must be attached before adding a visibility toggle.");
  }
  const wrapper = parent.createDiv({ cls: "kagami-password-wrap" });
  inputEl.before(wrapper);
  wrapper.append(inputEl);

  const toggleBtn = wrapper.createEl("button", {
    cls: "clickable-icon kagami-password-toggle",
    attr: { type: BUTTON_TYPE, "aria-label": `Show ${label}`, "aria-pressed": "false" },
  });
  setIcon(toggleBtn, "eye");

  let revealed = false;
  lifetime.registerDomEvent(toggleBtn, "click", () => {
    revealed = !revealed;
    inputEl.type = revealed ? "text" : "password";
    setIcon(toggleBtn, revealed ? "eye-off" : "eye");
    toggleBtn.setAttr("aria-label", `${revealed ? "Hide" : "Show"} ${label}`);
    toggleBtn.setAttr("aria-pressed", revealed ? "true" : "false");
  });
  return toggleBtn;
}

function createOneShotResolver<T>(resolve: (value: T) => void): (value: T) => void {
  let settled = false;
  return (value: T) => {
    if (settled) return;
    settled = true;
    resolve(value);
  };
}

export async function confirmAction(
  app: App,
  title: string,
  message: string,
  confirmLabel: string,
  destructive = false,
): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const finish = createOneShotResolver(resolve);
    const modal = new Modal(app);
    modal.setTitle(title);
    modal.contentEl.createEl("p", { cls: DESCRIPTION_CLASS, text: message });
    const actions = modal.contentEl.createDiv({ cls: ACTIONS_CLASS });
    actions.createEl("button", { text: "Cancel", attr: { type: BUTTON_TYPE } }).addEventListener("click", () => {
      finish(false);
      modal.close();
    });
    actions
      .createEl("button", {
        text: confirmLabel,
        cls: destructive ? "mod-warning" : "mod-cta",
        attr: { type: BUTTON_TYPE },
      })
      .addEventListener("click", () => {
        finish(true);
        modal.close();
      });
    modal.onClose = () => {
      finish(false);
    };
    modal.open();
  });
}

function mountPromptForm(
  modal: Modal,
  title: string,
  placeholder: string,
  isPassword: boolean,
  lifetime: Component,
  finish: (value: string | undefined) => void,
): HTMLInputElement {
  const form = modal.contentEl.createEl("form", { cls: "kagami-prompt-form" });
  const input = form.createEl("input", {
    cls: "kagami-prompt-input",
    attr: { type: isPassword ? "password" : "text", placeholder },
  });
  if (isPassword) attachPasswordToggle(input, title, lifetime);

  const actions = form.createDiv({ cls: ACTIONS_CLASS });
  actions.createEl("button", { text: "Cancel", attr: { type: BUTTON_TYPE } }).addEventListener("click", () => {
    finish(undefined);
    modal.close();
  });
  actions.createEl("button", { text: "Confirm", cls: "mod-cta", attr: { type: "submit" } });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    finish(input.value);
    modal.close();
  });
  return input;
}

export async function promptInput(
  app: App,
  title: string,
  description: string,
  placeholder = "",
  isPassword = false,
): Promise<string | undefined> {
  return await new Promise<string | undefined>((resolve) => {
    const finish = createOneShotResolver(resolve);
    const modal = new Modal(app);
    const lifetime = new Component();
    lifetime.load();
    modal.setTitle(title);
    if (description.length > 0) {
      modal.contentEl.createEl("p", { cls: DESCRIPTION_CLASS, text: description });
    }
    const input = mountPromptForm(modal, title, placeholder, isPassword, lifetime, finish);
    modal.onClose = () => {
      lifetime.unload();
      finish(undefined);
    };
    modal.open();
    input.focus();
  });
}

async function copyCodeWithFeedback(
  code: string,
  copyBtn: HTMLButtonElement,
  status: HTMLElement,
  setTimer: (id: number | undefined) => void,
): Promise<void> {
  try {
    await navigator.clipboard.writeText(code);
    setIcon(copyBtn, "check");
    copyBtn.addClass("is-copied");
    status.setText("Copied to clipboard.");
    setTimer(
      window.setTimeout(() => {
        setTimer(undefined);
        setIcon(copyBtn, "copy");
        copyBtn.removeClass("is-copied");
      }, 1500),
    );
  } catch (cause) {
    new Notice(`Could not copy to clipboard: ${String(cause)}`);
  }
}

export function showCopyableCodeModal(app: App, title: string, description: string, code: string): void {
  const modal = new Modal(app);
  let resetTimer: number | undefined;
  const replaceTimer = (next: number | undefined) => {
    if (resetTimer !== undefined) window.clearTimeout(resetTimer);
    resetTimer = next;
  };
  modal.setTitle(title);
  modal.contentEl.createEl("p", { cls: DESCRIPTION_CLASS, text: description });

  const boxWrap = modal.contentEl.createDiv({ cls: "kagami-code-box-wrap" });
  boxWrap.createEl("textarea", {
    cls: "kagami-code-box kagami-code-box--with-action",
    attr: { readonly: "", rows: "3", "aria-label": title, spellcheck: "false" },
    text: code,
  });
  const copyBtn = boxWrap.createEl("button", {
    cls: "clickable-icon kagami-code-copy-btn",
    attr: { type: BUTTON_TYPE, "aria-label": `Copy ${title}` },
  });
  setIcon(copyBtn, "copy");
  const status = modal.contentEl.createEl("p", {
    cls: "kagami-status-note",
    attr: { role: "status", "aria-live": "polite" },
  });

  copyBtn.addEventListener("click", () => {
    void copyCodeWithFeedback(code, copyBtn, status, replaceTimer);
  });

  const actions = modal.contentEl.createDiv({ cls: ACTIONS_CLASS });
  actions
    .createEl("button", { cls: "mod-cta", text: "Close", attr: { type: BUTTON_TYPE } })
    .addEventListener("click", () => {
      modal.close();
    });

  modal.onClose = () => {
    replaceTimer(undefined);
  };
  modal.open();
}

export function showQrSvgModal(app: App, title: string, description: string, svgMarkup: string): void {
  const modal = new Modal(app);
  modal.setTitle(title);
  modal.contentEl.createEl("p", { cls: DESCRIPTION_CLASS, text: description });
  const container = modal.contentEl.createDiv({ cls: "kagami-qr-container" });
  const parsed = new DOMParser().parseFromString(svgMarkup, "image/svg+xml");
  const svg = parsed.documentElement;
  if (svg.tagName.toLowerCase() === "svg") {
    container.append(activeDocument.importNode(svg, true));
  }
  const actions = modal.contentEl.createDiv({ cls: ACTIONS_CLASS });
  actions
    .createEl("button", { cls: "mod-cta", text: "Close", attr: { type: BUTTON_TYPE } })
    .addEventListener("click", () => {
      modal.close();
    });
  modal.open();
}
