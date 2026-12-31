import type { App } from "@/deps";
import { Setting, setIcon } from "@/deps";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/settings";
import { isValidCouchDBServerURL } from "@/modules/features/setup-wizard/connection/couch-db-connection-probe";
import { checkConfig } from "@/modules/features/setup-wizard/connection/couch-db-checks";
import type { ConfigCheckResult } from "@/modules/features/setup-wizard/connection/couch-db-checks";
import { confirmAction } from "./initialisation-confirm-modal";
import { SetupFormModal } from "./setup-form-modal";

export interface SetupModalActions {
  probe(settings: ObsidianLiveSyncSettings): Promise<void>;
  connect(settings: ObsidianLiveSyncSettings, signal: AbortSignal): Promise<boolean>;
  importURI(): Promise<boolean>;
}

export async function fixServerSettings(app: App, results: ConfigCheckResult[]): Promise<boolean> {
  const fixes = results.filter((result) => "fix" in result);
  if (!fixes.length) return false;
  const changes = fixes.map((fix) => `${fix.settingKey} = ${fix.expectedValue}`).join("\n");
  if (
    !(await confirmAction(
      app,
      "Fix server settings",
      `Apply these changes to the server?\n\n${changes}`,
      "Apply changes",
    ))
  )
    return false;
  for (const fix of fixes) await fix.fix();
  return true;
}

export class SetupModal extends SetupFormModal<boolean> {
  constructor(
    app: App,
    resolve: (result: boolean | "cancelled") => void,
    private readonly settings: ObsidianLiveSyncSettings,
    private readonly actions: SetupModalActions,
  ) {
    super(app, resolve);
  }

  override onOpen(): void {
    super.onOpen();
    this.setTitle("Set up CouchDB sync");
    const form = this.contentEl.createEl("form", { cls: "kagami-form", attr: { novalidate: "" } });
    const url = this.field(form, "Server URL", this.settings.couchDB_URI, "text", "url", (value) =>
      isValidCouchDBServerURL(value.trim()) ? "" : "Enter a complete HTTP or HTTPS server URL.",
    );
    url.inputMode = "url";
    url.placeholder = "https://couchdb.example.com";
    const username = this.field(form, "Username", this.settings.couchDB_USER, "text", "username");
    const password = this.field(form, "Password", this.settings.couchDB_PASSWORD, "password", "current-password");
    const database = this.field(form, "Database name", this.settings.couchDB_DBNAME, "text", "off", (value) =>
      value.trim() ? "" : "Enter the database name.",
    );
    const passphrase = this.field(form, "Encryption passphrase", this.settings.passphrase, "password", "new-password");
    const options = form.createEl("details", { cls: "kagami-form-details" });
    const summary = options.createEl("summary");
    setIcon(summary.createSpan({ cls: "kagami-form-details-icon", attr: { "aria-hidden": "true" } }), "chevron-right");
    summary.createSpan({ text: "Connection options" });
    let useRequestAPI = this.settings.useRequestAPI;
    let customHeaders = this.settings.couchDB_CustomHeaders;
    new Setting(options).setName("Use Obsidian request API").addToggle((toggle) => {
      toggle.setValue(useRequestAPI).onChange((value) => {
        useRequestAPI = value;
      });
    });
    new Setting(options).setName("Custom headers").addTextArea((text) => {
      text.setValue(customHeaders).onChange((value) => {
        customHeaders = value;
      });
    });
    const issues = form.createDiv({ cls: "kagami-form-error", attr: { "aria-live": "polite" } });
    const actionsRow = form.createDiv({ cls: "modal-button-container" });
    const imported = actionsRow.createEl("button", {
      text: "Import setup URI",
      type: "button",
    });
    this.lifetime.registerDomEvent(imported, "click", () => {
      if (!this.running)
        void this.actions.importURI().then((result) => {
          if (result) this.finish(true);
        });
    });
    const submit = actionsRow.createEl("button", { text: "Connect and start syncing", cls: "mod-cta", type: "submit" });
    const run = async () => {
      if (this.running) return;
      url.dispatchEvent(new FocusEvent("blur"));
      database.dispatchEvent(new FocusEvent("blur"));
      if (!isValidCouchDBServerURL(url.value.trim()) || !database.value.trim()) return;
      if (Boolean(username.value.trim()) !== Boolean(password.value)) {
        issues.setText(
          "Enter both the username and password, or leave both blank for a server using custom authentication.",
        );
        return;
      }
      this.running = true;
      submit.disabled = true;
      submit.setText("Connecting…");
      const draft: ObsidianLiveSyncSettings = {
        ...this.settings,
        couchDB_URI: url.value.trim().replace(/\/+$/, ""),
        couchDB_USER: username.value.trim(),
        couchDB_PASSWORD: password.value,
        couchDB_DBNAME: database.value.trim(),
        passphrase: passphrase.value,
        useRequestAPI,
        couchDB_CustomHeaders: customHeaders,
      };
      try {
        issues.empty();
        await this.actions.probe(draft);
        const results = await checkConfig(draft);
        if (this.closed) return;
        const errors = results.filter((result) => "result" in result && result.result === "error");
        if (errors.length) {
          for (const result of errors) issues.createEl("p", { text: result.message, cls: "mod-warning" });
          if (errors.some((result) => "fix" in result)) {
            const fix = issues.createEl("button", { text: "Fix server settings", type: "button" });
            this.lifetime.registerDomEvent(fix, "click", () => {
              if (this.running) return;
              void (async () => {
                this.running = true;
                fix.disabled = true;
                submit.disabled = true;
                let fixed = false;
                try {
                  fixed = await fixServerSettings(this.app, results);
                } catch (cause) {
                  if (!this.closed) issues.createEl("p", { text: String(cause), cls: "mod-warning" });
                } finally {
                  fix.disabled = false;
                  submit.disabled = false;
                  this.running = false;
                }
                if (fixed && !this.closed) await run();
              })();
            });
          }
          return;
        }
        if (await this.actions.connect(draft, this.cancellation.signal)) this.finish(true);
      } catch (cause) {
        if (!this.closed) issues.setText(cause instanceof Error ? cause.message : "Could not connect to the server.");
      } finally {
        this.running = false;
        submit.disabled = false;
        submit.setText("Connect and start syncing");
      }
    };
    this.lifetime.registerDomEvent(form, "submit", (event) => {
      event.preventDefault();
      void run();
    });
    this.focus(url);
  }

  static ask(app: App, settings: ObsidianLiveSyncSettings, actions: SetupModalActions): Promise<boolean | "cancelled"> {
    return new Promise((resolve) => {
      new SetupModal(app, resolve, settings, actions).open();
    });
  }
}
