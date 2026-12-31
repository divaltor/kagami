import type { App } from "@/deps";
import { ConfirmationModal, Setting } from "@/deps";
import type {
  FetchEverythingResult,
  RebuildEverythingResult,
  ResultTypeBackup,
  ResultTypeVault,
} from "@/modules/features/setup-wizard/dialogs/setup-dialog-types";

export class FetchEverythingModal extends ConfirmationModal {
  private result: FetchEverythingResult = "cancelled";

  constructor(
    app: App,
    private readonly resolve: (result: FetchEverythingResult) => void,
  ) {
    super(app);
    this.setTitle("Download everything from server");
    this.contentEl.addClass?.("kagami-settings");
    this.contentEl.createEl("p", {
      text: "This replaces this device's local database. Unsynchronised vault changes may become conflicts. Back up this vault before continuing.",
    });
    let vault: ResultTypeVault = "cancelled";
    let backup: ResultTypeBackup = "cancelled";
    let preventFetchingConfig = false;
    let refresh = () => {};
    new Setting(this.contentEl).setName("Current vault contents").addDropdown((dropdown) => {
      dropdown
        .addOptions({
          cancelled: "Choose the vault state",
          identical: "Almost identical to the server",
          independent: "Empty, or only new files",
          unbalanced: "May differ from the server",
        })
        .onChange((value) => {
          if (value === "identical" || value === "independent" || value === "unbalanced" || value === "cancelled")
            vault = value;
          refresh();
        });
    });
    new Setting(this.contentEl).setName("Backup").addDropdown((dropdown) => {
      dropdown
        .addOptions({
          cancelled: "Choose a backup option",
          backup_done: "I have backed up this vault",
          backup_skipped: "I accept the risk of proceeding without a backup",
          unable_to_backup: "I cannot create a backup",
        })
        .onChange((value) => {
          if (
            value === "backup_done" ||
            value === "backup_skipped" ||
            value === "unable_to_backup" ||
            value === "cancelled"
          )
            backup = value;
          refresh();
        });
    });
    new Setting(this.contentEl)
      .setName("Use this device's settings")
      .setDesc("Skip checking and applying synchronisation settings from the remote.")
      .addToggle((toggle) => {
        toggle.onChange((value) => {
          preventFetchingConfig = value;
        });
      });
    this.addButton((button) => {
      refresh = () => {
        button.setDisabled(vault === "cancelled" || (backup !== "backup_done" && backup !== "backup_skipped"));
      };
      button
        .setButtonText("Download and resume sync")
        .setCta()
        .onClick(() => {
          this.result = { vault, backup, extra: { preventFetchingConfig } };
        });
      refresh();
    });
    this.addCancelButton();
  }

  override onClose(): void {
    this.resolve(this.result);
  }

  static ask(app: App): Promise<FetchEverythingResult> {
    return new Promise((resolve) => {
      new FetchEverythingModal(app, resolve).open();
    });
  }
}

export class RebuildEverythingModal extends ConfirmationModal {
  private result: RebuildEverythingResult = "cancelled";

  constructor(
    app: App,
    private readonly resolve: (result: RebuildEverythingResult) => void,
  ) {
    super(app);
    this.setTitle("Overwrite server with this vault");
    this.contentEl.addClass?.("kagami-settings");
    this.contentEl.createEl("p", {
      text: "All server synchronisation data will be deleted and rebuilt from this device. Changes only on other devices can be lost. Back up this vault and the server before continuing.",
    });
    let backup: ResultTypeBackup = "cancelled";
    let preventFetchingConfig = false;
    let acknowledged = false;
    let refresh = () => {};
    new Setting(this.contentEl)
      .setName("Confirm irreversible server overwrite")
      .setDesc("Changes only on other devices can be lost, and other devices must reset their synchronisation.")
      .addToggle((toggle) => {
        toggle.onChange((value) => {
          acknowledged = value;
          refresh();
        });
      });
    new Setting(this.contentEl).setName("Backup").addDropdown((dropdown) => {
      dropdown
        .addOptions({
          cancelled: "Choose a backup option",
          backup_done: "I have backed up this vault",
          backup_skipped: "I accept the risk of proceeding without a backup",
          unable_to_backup: "I cannot create a backup",
        })
        .onChange((value) => {
          if (
            value === "backup_done" ||
            value === "backup_skipped" ||
            value === "unable_to_backup" ||
            value === "cancelled"
          )
            backup = value;
          refresh();
        });
    });
    new Setting(this.contentEl)
      .setName("Use this device's settings")
      .setDesc("Skip checking synchronisation settings from the remote.")
      .addToggle((toggle) => {
        toggle.onChange((value) => {
          preventFetchingConfig = value;
        });
      });
    this.addButton((button) => {
      refresh = () => {
        button.setDisabled(!acknowledged || (backup !== "backup_done" && backup !== "backup_skipped"));
      };
      button
        .setButtonText("Overwrite server")
        .setWarning()
        .onClick(() => {
          this.result = { backup, extra: { preventFetchingConfig } };
        });
      refresh();
    });
    this.addCancelButton();
  }

  override onClose(): void {
    this.resolve(this.result);
  }

  static ask(app: App): Promise<RebuildEverythingResult> {
    return new Promise((resolve) => {
      new RebuildEverythingModal(app, resolve).open();
    });
  }
}
