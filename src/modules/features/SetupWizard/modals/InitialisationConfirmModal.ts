import type { App } from "@/deps";
import { ConfirmationModal } from "@/deps";

export type InitialisationChoice = "fetch" | "rebuild" | "cancelled";

export class InitialisationConfirmModal extends ConfirmationModal {
  private result: InitialisationChoice = "cancelled";

  constructor(
    app: App,
    private readonly resolve: (choice: InitialisationChoice) => void,
  ) {
    super(app);
    this.setTitle("Choose the source of sync data");
    this.contentEl.createEl("p", {
      text: "Download reconstructs this device from the server. Overwrite replaces the server with this vault; changes only on other devices can be lost. Back up unsynchronised files before continuing.",
    });
    this.addButton((button) => {
      button
        .setButtonText("Download from server")
        .setCta()
        .onClick(() => {
          this.result = "fetch";
        });
    });
    this.addButton((button) => {
      button
        .setButtonText("Overwrite server with this vault")
        .setWarning()
        .onClick(() => {
          this.result = "rebuild";
        });
    });
    this.addCancelButton();
  }

  override onClose(): void {
    this.resolve(this.result);
  }

  static choose(app: App): Promise<InitialisationChoice> {
    return new Promise((resolve) => {
      new InitialisationConfirmModal(app, resolve).open();
    });
  }
}

export function confirmAction(
  app: App,
  title: string,
  message: string,
  buttonText: string,
  destructive = false,
): Promise<boolean> {
  return new Promise((resolve) => {
    let accepted = false;
    const modal = new ConfirmationModal(app);
    modal.setTitle(title);
    modal.contentEl.createEl("p", { text: message });
    modal.addButton((button) => {
      button.setButtonText(buttonText).onClick(() => {
        accepted = true;
      });
      if (destructive) button.setWarning();
      else button.setCta();
    });
    modal.addCancelButton();
    modal.onClose = () => resolve(accepted);
    modal.open();
  });
}
