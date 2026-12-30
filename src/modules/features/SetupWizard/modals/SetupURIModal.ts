import type { App } from "@/deps";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/settings";
import { decodeSetupURISettingsInput } from "@vrtmrz/livesync-commonlib/setup-uri";
import { SetupFormModal } from "./SetupFormModal";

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
    const form = this.contentEl.createEl("form", { attr: { novalidate: "" } });
    const uri = this.field(form, "Setup URI", this.uri);
    const passphrase = this.field(form, "Passphrase", "", "password", "current-password");
    const error = form.createEl("p", { cls: "mod-warning", attr: { role: "alert" } });
    const submit = form.createEl("button", { text: "Connect and download", cls: "mod-cta", type: "submit" });
    this.lifetime.registerDomEvent(form, "submit", (event) => {
      event.preventDefault();
      if (this.running) return;
      void (async () => {
        this.running = true;
        submit.disabled = true;
        submit.setText("Connecting…");
        try {
          if (!uri.value.trim() || !passphrase.value) throw new Error("Enter the setup URI and its passphrase.");
          const settings = await decodeSetupURISettingsInput(uri.value.trim(), passphrase.value);
          if (!settings) throw new Error("The setup URI could not be decoded.");
          this.finish(settings);
        } catch (cause) {
          if (!this.closed)
            error.setText(cause instanceof Error ? cause.message : "The setup URI could not be decoded.");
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
