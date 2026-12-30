import { ButtonComponent, setIcon } from "@/deps.ts";
import { App, FuzzySuggestModal, MarkdownRenderer, Modal, Platform, Plugin, Setting, Component } from "@/deps.ts";
import { EVENT_PLUGIN_UNLOADED, eventHub } from "@/common/events.ts";
import { compatGlobal, type CompatIntervalHandle } from "@vrtmrz/livesync-commonlib/compat/common/coreEnvFunctions";
import { $msg } from "@/common/translation";

class AutoClosableModal extends Modal {
    _closeByUnload = () => {
        eventHub.off(EVENT_PLUGIN_UNLOADED, this._closeByUnload);
        this.close();
    };

    constructor(app: App) {
        super(app);
        eventHub.once(EVENT_PLUGIN_UNLOADED, this._closeByUnload);
    }
    override onClose() {
        eventHub.off(EVENT_PLUGIN_UNLOADED, this._closeByUnload);
    }
}

export function attachPasswordToggle(
    input: HTMLInputElement,
    labelName: string,
    lifetime?: Component
): HTMLButtonElement {
    const parent = input.parentElement;
    if (parent && !parent.hasClass("kagami-password-field")) {
        const wrapper = parent.createDiv({ cls: "kagami-password-field" });
        parent.insertBefore(wrapper, input);
        wrapper.appendChild(input);
    }
    const host = input.parentElement!;
    const targetName = labelName.trim().toLowerCase() || "password";
    const button = host.createEl("button", {
        cls: "clickable-icon kagami-input-action-btn",
        attr: {
            type: "button",
            "aria-label": `Show ${targetName}`,
            "aria-pressed": "false",
        },
    });
    setIcon(button, "eye");

    const preventBlur = (event: MouseEvent) => {
        // Keep focus inside the input so toggling visibility does not trigger blur validation or saves.
        event.preventDefault();
    };
    const toggle = () => {
        const nextVisible = input.type === "password";
        input.type = nextVisible ? "text" : "password";
        setIcon(button, nextVisible ? "eye-off" : "eye");
        button.setAttr("aria-label", `${nextVisible ? "Hide" : "Show"} ${targetName}`);
        button.setAttr("aria-pressed", String(nextVisible));
        const end = input.value.length;
        input.focus();
        try {
            input.setSelectionRange(end, end);
        } catch {
            // Selection range is unsupported on some input states.
        }
    };

    if (lifetime) {
        lifetime.registerDomEvent(button, "mousedown", preventBlur);
        lifetime.registerDomEvent(button, "click", toggle);
    } else {
        button.addEventListener("mousedown", preventBlur);
        button.addEventListener("click", toggle);
    }
    return button;
}

export class InputStringDialog extends AutoClosableModal {
    result: string | false = false;
    onSubmit: (result: string | false) => void;
    title: string;
    key: string;
    placeholder: string;
    isManuallyClosed = false;
    isPassword = false;
    private readonly signal?: AbortSignal;
    private readonly onAbort = () => this.close();

    constructor(
        app: App,
        title: string,
        key: string,
        placeholder: string,
        isPassword: boolean,
        onSubmit: (result: string | false) => void,
        signal?: AbortSignal
    ) {
        super(app);
        this.onSubmit = onSubmit;
        this.title = title;
        this.placeholder = placeholder;
        this.key = key;
        this.isPassword = isPassword;
        this.signal = signal;
    }

    override onOpen() {
        if (this.signal?.aborted) {
            this.close();
            return;
        }
        this.signal?.addEventListener("abort", this.onAbort, { once: true });
        const { contentEl } = this;
        this.titleEl.setText(this.title);
        const formEl = contentEl.createEl("form", { cls: "kagami-form", attr: { novalidate: "" } });
        const row = formEl.createEl("label", { cls: "setting-item kagami-form-row" });
        const info = row.createDiv({ cls: "setting-item-info" });
        info.createDiv({ text: this.key, cls: "setting-item-name" });
        const control = row.createDiv({ cls: "setting-item-control" });
        const input = control.createEl("input", {
            type: this.isPassword ? "password" : "text",
            attr: {
                placeholder: this.placeholder,
                autocomplete: this.isPassword ? "current-password" : "off",
                spellcheck: "false",
            },
        });
        if (this.isPassword) {
            attachPasswordToggle(input, this.key);
        }
        input.addEventListener("input", () => {
            this.result = input.value;
        });
        input.addEventListener("keydown", (event) => {
            if (event.key === "Enter" && event.isComposing) {
                event.preventDefault();
            }
        });
        const buttons = formEl.createDiv({ cls: "modal-button-container" });
        buttons
            .createEl("button", { text: $msg("Cancel"), attr: { type: "button" } })
            .addEventListener("click", () => {
                this.close();
            });
        buttons.createEl("button", { text: $msg("Ok"), cls: "mod-cta", attr: { type: "submit" } });
        formEl.addEventListener("submit", (event) => {
            event.preventDefault();
            this.result = input.value;
            this.isManuallyClosed = true;
            this.close();
        });
        if (!Platform.isMobile) {
            input.focus();
        }
    }

    override onClose() {
        this.signal?.removeEventListener("abort", this.onAbort);
        super.onClose();
        const { contentEl } = this;
        contentEl.empty();
        if (this.isManuallyClosed) {
            this.onSubmit(this.result);
        } else {
            this.onSubmit(false);
        }
    }
}
export class PopoverSelectString extends FuzzySuggestModal<string> {
    _app: App;
    callback: ((e: string) => void) | undefined = () => {};
    getItemsFun: () => string[] = () => {
        return ["yes", "no"];
    };

    constructor(
        app: App,
        note: string,
        placeholder: string | undefined,
        getItemsFun: (() => string[]) | undefined,
        callback: (e: string) => void
    ) {
        super(app);
        this._app = app;
        this.setPlaceholder((placeholder ?? "y/n) ") + note);
        if (getItemsFun) this.getItemsFun = getItemsFun;
        this.callback = callback;
    }

    getItems(): string[] {
        return this.getItemsFun();
    }

    getItemText(item: string): string {
        return item;
    }

    onChooseItem(item: string, evt: MouseEvent | KeyboardEvent): void {
        // debugger;
        this.callback?.(item);
        this.callback = undefined;
    }
    override onClose(): void {
        compatGlobal.setTimeout(() => {
            if (this.callback) {
                this.callback("");
                this.callback = undefined;
            }
        }, 100);
    }
}

export class MessageBox<T extends readonly string[]> extends AutoClosableModal {
    plugin: Plugin;
    title: string;
    contentMd: string;
    buttons: T;
    result: string | false = false;
    isManuallyClosed = false;
    defaultAction: string | undefined;
    timeout: number | undefined;
    timer: CompatIntervalHandle | undefined = undefined;
    defaultButtonComponent: ButtonComponent | undefined;
    wideButton: boolean;

    onSubmit: (result: string | false) => void;
    component: Component = new Component();

    constructor(
        plugin: Plugin,
        title: string,
        contentMd: string,
        buttons: T,
        defaultAction: T[number],
        timeout: number | undefined,
        wideButton: boolean,
        onSubmit: (result: T[number] | false) => void
    ) {
        super(plugin.app);
        this.plugin = plugin;
        this.title = title;
        this.contentMd = contentMd;
        this.buttons = buttons;
        this.onSubmit = onSubmit;
        this.defaultAction = defaultAction;
        this.timeout = timeout;
        this.wideButton = wideButton;
        if (this.timeout) {
            this.timer = compatGlobal.setInterval(() => {
                if (this.timeout === undefined) return;
                this.timeout--;
                if (this.timeout < 0) {
                    if (this.timer) {
                        compatGlobal.clearInterval(this.timer);
                        this.defaultButtonComponent?.setButtonText(`${defaultAction}`);
                        this.timer = undefined;
                    }
                    this.result = defaultAction;
                    this.isManuallyClosed = true;
                    this.close();
                } else {
                    this.defaultButtonComponent?.setButtonText(`( ${this.timeout} ) ${defaultAction}`);
                }
            }, 1000);
        }
    }

    override onOpen() {
        this.component.load();
        const { contentEl } = this;
        contentEl.closest(".modal-container")?.classList.add("livesync-message-box-container");
        this.titleEl.setText(this.title);
        const div = contentEl.createDiv();
        div.addClass("sls-message-box-markdown");
        void MarkdownRenderer.render(this.plugin.app, this.contentMd, div, "/", this.component);
        const buttonSetting = new Setting(contentEl);
        const labelWrapper = contentEl.createDiv();
        labelWrapper.addClass("sls-dialogue-note-wrapper");
        const labelEl = labelWrapper.createEl("label", {
            text: $msg("To stop the countdown, tap anywhere on the dialogue"),
        });
        labelEl.addClass("sls-dialogue-note-countdown");
        if (!this.timeout || !this.timer) {
            labelWrapper.empty();
            labelWrapper.addClass("sls-hidden");
        }

        buttonSetting.infoEl.addClass("sls-hidden");
        buttonSetting.controlEl.addClass("sls-message-box-button-control");
        if (this.wideButton) {
            buttonSetting.controlEl.addClass("sls-message-box-button-control-wide");
        }
        contentEl.addEventListener("click", () => {
            if (this.timer) {
                labelWrapper.empty();
                labelWrapper.addClass("sls-hidden");
                compatGlobal.clearInterval(this.timer);
                this.timer = undefined;
                this.defaultButtonComponent?.setButtonText(`${this.defaultAction}`);
            }
        });
        for (const button of this.buttons) {
            buttonSetting.addButton((btn) => {
                btn.setButtonText(button).onClick(() => {
                    this.isManuallyClosed = true;
                    this.result = button;
                    if (this.timer) {
                        compatGlobal.clearInterval(this.timer);
                        this.timer = undefined;
                    }
                    this.close();
                });
                if (button == this.defaultAction) {
                    this.defaultButtonComponent = btn;
                    btn.setCta();
                }
                if (this.wideButton) {
                    btn.buttonEl.addClass("sls-message-box-wide-button");
                }
                return btn;
            });
        }
    }

    override onClose() {
        super.onClose();
        this.component.unload();
        const { contentEl } = this;
        contentEl.empty();
        if (this.timer) {
            compatGlobal.clearInterval(this.timer);
            this.timer = undefined;
        }
        if (this.isManuallyClosed) {
            this.onSubmit(this.result);
        } else {
            this.onSubmit(false);
        }
    }
}

export function confirmWithMessage<T extends readonly string[]>(
    plugin: Plugin,
    title: string,
    contentMd: string,
    buttons: T,
    defaultAction: T[number],
    timeout?: number
): Promise<T[number] | false> {
    return new Promise((res) => {
        const dialog = new MessageBox(plugin, title, contentMd, buttons, defaultAction, timeout, false, (result) =>
            res(result)
        );
        dialog.open();
    });
}
export function confirmWithMessageWithWideButton<T extends readonly string[]>(
    plugin: Plugin,
    title: string,
    contentMd: string,
    buttons: T,
    defaultAction: T[number],
    timeout?: number
): Promise<T[number] | false> {
    return new Promise((res) => {
        const dialog = new MessageBox(plugin, title, contentMd, buttons, defaultAction, timeout, true, (result) =>
            res(result)
        );
        dialog.open();
    });
}

export const askYesNo = (app: App, message: string): Promise<"yes" | "no"> => {
    return new Promise((res) => {
        const popover = new PopoverSelectString(app, message, undefined, undefined, (result) =>
            res(result as "yes" | "no")
        );
        popover.open();
    });
};

export const askSelectString = (app: App, message: string, items: string[]): Promise<string> => {
    const getItemsFun = () => items;
    return new Promise((res) => {
        const popover = new PopoverSelectString(app, message, "", getItemsFun, (result) => res(result));
        popover.open();
    });
};

export const askString = (
    app: App,
    title: string,
    key: string,
    placeholder: string,
    isPassword: boolean = false,
    signal?: AbortSignal
): Promise<string | false> => {
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise((res) => {
        const dialog = new InputStringDialog(app, title, key, placeholder, isPassword, (result) => res(result), signal);
        dialog.open();
    });
};
