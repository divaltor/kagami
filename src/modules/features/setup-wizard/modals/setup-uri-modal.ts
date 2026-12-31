import type { App } from "@/deps";
import { configURIBase } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/settings";
import { decodeSetupURISettingsInput } from "@vrtmrz/livesync-commonlib/setup-uri";
import { normaliseSetupURIForDecode } from "@/service-features/setup-obsidian/setup-uri-format";
import { SetupFormModal } from "./setup-form-modal";

export class SetupURIModal extends SetupFormModal<Partial<ObsidianLiveSyncSettings>> {
  constructor(
    app: App,
    resolve: (result: Partial<ObsidianLiveSyncSettings> | "cancelled") => void,
    private readonly uri = "",
  ) {
    super(app, resolve);
  }

  override onOpen(): void {
    super.onOpen();
    this.setTitle("Connect with setup URI");
    const form = this.contentEl.createEl("form", { cls: "kagami-form", attr: { novalidate: "" } });
    form.createEl("p", {
      cls: "setting-item-description",
      text: "Paste a Kagami (obsidian://setupkagami?...) or Self-hosted LiveSync (obsidian://setuplivesync?...) setup URI.",
    });
    const uri = this.field(form, "Setup URI", this.uri);
    const passphrase = this.field(form, "Passphrase", "", "password", "current-password");
    passphrase.placeholder = "Optional";
    const error = form.createEl("p", { cls: "kagami-form-error mod-warning", attr: { role: "alert" } });
    const actionsRow = form.createDiv({ cls: "modal-button-container" });
    const submit = actionsRow.createEl("button", { text: "Connect and download", cls: "mod-cta", type: "submit" });
    this.lifetime.registerDomEvent(form, "submit", (event) => {
      event.preventDefault();
      if (this.running) return;
      void (async () => {
        this.running = true;
        submit.disabled = true;
        submit.setText("Connecting…");
        error.setText("");
        try {
          const normalisedURI = normaliseSetupURIForDecode(uri.value);
          if (!normalisedURI) {
            error.setText("Enter a setup URI.");
            return;
          }
          if (!normalisedURI.startsWith(configURIBase)) {
            error.setText("Enter a valid Kagami or Self-hosted LiveSync setup URI.");
            return;
          }
          const settings = await decodeSetupURISettingsInput(normalisedURI, passphrase.value);
          if (!settings) throw new Error("The setup URI could not be decoded.");
          this.finish(settings);
        } catch {
          if (!this.closed) {
            error.setText(
              passphrase.value
                ? "The setup URI could not be decoded. Check the URI and passphrase."
                : "This setup URI requires a passphrase, or the URI is invalid.",
            );
          }
        } finally {
          this.running = false;
          submit.disabled = false;
          submit.setText("Connect and download");
        }
      })();
    });
    this.focus(uri);
  }

  static ask(app: App, uri = ""): Promise<Partial<ObsidianLiveSyncSettings> | "cancelled"> {
    return new Promise((resolve) => {
      new SetupURIModal(app, resolve, uri).open();
    });
  }
}
