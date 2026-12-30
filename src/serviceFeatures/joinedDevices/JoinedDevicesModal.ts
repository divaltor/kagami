import { type App, Menu, Modal, setIcon } from "@/deps";
import { $msg as translate } from "@/common/translation";
import type { JoinedDeviceRow, JoinedDevicesDialogOptions, JoinedDevicesView } from "./types";

const LOAD_ERROR =
  "The device information could not be loaded. Close this dialogue and open Joined devices again if the remote configuration has changed.";

function formatLastConnected(timestamp: number | undefined) {
  if (timestamp === undefined || !Number.isFinite(timestamp) || timestamp <= 0) return translate("Not recorded");
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return translate("Not recorded");
  return date.toLocaleString();
}

/** Lists the devices recorded by the active remote and lets the user mute or forget them. */
export class JoinedDevicesModal extends Modal {
  private view?: JoinedDevicesView;
  private isRefreshing = false;
  private confirmingId?: string;
  private forgettingId?: string;
  private savingPreferenceId?: string;
  private statusMessage = "";
  private errorMessage = "";
  private preferenceError = "";
  private deviceMenu?: Menu;
  private disposed = false;
  private resolve?: () => void;

  constructor(
    app: App,
    private readonly options: JoinedDevicesDialogOptions,
  ) {
    super(app);
  }

  openAndWait(): Promise<void> {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.open();
    });
  }

  private get busy() {
    return this.isRefreshing || this.forgettingId !== undefined || this.savingPreferenceId !== undefined;
  }

  override onOpen() {
    this.titleEl.setText(translate("Joined devices"));
    this.render();
    void this.refreshView();
  }

  override onClose() {
    this.disposed = true;
    this.deviceMenu?.hide();
    this.deviceMenu = undefined;
    this.options.cancel();
    this.contentEl.empty();
    this.resolve?.();
    this.resolve = undefined;
  }

  private async saveVersionNoticesHidden(id: string, hidden: boolean) {
    if (this.disposed || this.busy) return;
    this.savingPreferenceId = id;
    this.preferenceError = "";
    this.render();
    try {
      await this.options.setVersionNoticesHidden(id, hidden);
      if (this.disposed || !this.view) return;
      this.view = {
        ...this.view,
        devices: this.view.devices.map((device) =>
          device.id === id ? { ...device, versionNoticesHidden: hidden } : device,
        ),
      };
      this.savingPreferenceId = undefined;
      await this.refreshView();
    } catch {
      if (!this.disposed) {
        this.preferenceError = translate("The notification preference could not be saved. Try again.");
      }
    } finally {
      if (!this.disposed) {
        this.savingPreferenceId = undefined;
        this.render();
      }
    }
  }

  private async refreshView(afterForget = false) {
    if (this.disposed || this.isRefreshing || (this.forgettingId !== undefined && !afterForget)) return;
    this.isRefreshing = true;
    this.errorMessage = "";
    if (!afterForget) {
      this.statusMessage = "";
      this.confirmingId = undefined;
    }
    this.render();
    try {
      const view = await this.options.refresh();
      if (this.disposed) return;
      this.view = view;
    } catch {
      if (!this.disposed) this.errorMessage = translate(LOAD_ERROR);
    } finally {
      if (!this.disposed) {
        this.isRefreshing = false;
        this.render();
      }
    }
  }

  private openDeviceMenu(button: HTMLButtonElement, device: JoinedDeviceRow) {
    if (this.disposed || this.busy || device.self) return;
    this.deviceMenu?.hide();
    this.deviceMenu = new Menu().addItem((item) => {
      item
        .setTitle(translate("Forget device record…"))
        .setIcon("trash-2")
        .setWarning(true)
        .onClick(() => this.toggleConfirmation(device));
    });
    const rect = button.getBoundingClientRect();
    this.deviceMenu.showAtPosition({ x: rect.right, y: rect.bottom }, button.ownerDocument);
  }

  private toggleConfirmation(device: JoinedDeviceRow) {
    if (this.disposed || this.busy || device.self) return;
    this.confirmingId = this.confirmingId === device.id ? undefined : device.id;
    this.errorMessage = "";
    this.statusMessage = "";
    this.render();
  }

  private async forgetDevice(device: JoinedDeviceRow) {
    if (this.disposed || this.busy || device.self || this.confirmingId !== device.id) return;
    this.forgettingId = device.id;
    this.confirmingId = undefined;
    this.errorMessage = "";
    this.statusMessage = "";
    this.render();
    try {
      const result = await this.options.forget(device.id);
      if (this.disposed) return;
      if (result === "forgotten") {
        this.statusMessage = translate("The device record was forgotten.");
        await this.refreshView(true);
      } else if (result === "not-found") {
        this.statusMessage = translate("The device record was already absent.");
        await this.refreshView(true);
      } else if (result === "conflict") {
        this.errorMessage = translate(
          "The device list changed while you were trying to forget this device. Refresh the list before trying again.",
        );
      } else {
        this.errorMessage = translate(
          "This remote does not support conditional updates, so the device record could not be removed.",
        );
      }
    } catch {
      if (!this.disposed) {
        this.errorMessage = translate(
          "Joined devices could not be updated. Refresh the list and try again. If the remote configuration has changed, close this dialogue and open Joined devices again.",
        );
      }
    } finally {
      if (!this.disposed) {
        this.forgettingId = undefined;
        this.render();
      }
    }
  }

  private stateMessage(parent: HTMLElement, text: string) {
    const p = parent.createEl("p", { cls: "op-warn-info", text });
    p.setCssStyles({ margin: "0", overflowWrap: "anywhere" });
    return p;
  }

  private errorLine(parent: HTMLElement, text: string) {
    parent.createEl("p", { cls: "mod-warning", text, attr: { role: "alert" } }).setCssStyles({
      margin: "0",
      color: "var(--text-error)",
    });
  }

  private render() {
    if (this.disposed) return;
    const el = this.contentEl;
    el.empty();
    el.setCssStyles({ display: "flex", flexDirection: "column", gap: "var(--size-4-2)", minWidth: "0" });
    const busy = this.busy;
    const view = this.view;

    el.createEl("p", {
      text: translate(
        "This list shows device information recorded by the remote. It does not show whether a device is online now.",
      ),
    });
    this.stateMessage(
      el,
      "Synchronisation between different plug-in versions is generally safe unless the connection is explicitly blocked. However, it may be less efficient or use more storage.",
    );
    el.createEl("p", {
      cls: "setting-item-description",
      text: translate(
        "Version notice choices are saved only for this Vault on this device. Compatibility checks remain enabled.",
      ),
    });
    if (this.preferenceError) this.errorLine(el, this.preferenceError);

    if (view) {
      if (!view.milestonePresent) {
        this.stateMessage(el, translate("This remote does not currently have a record of joined devices."));
      }
      if (view.cleaned) {
        this.stateMessage(
          el,
          translate("This remote has been cleaned. Use the existing recovery process to join devices again as needed."),
        );
      }
      if (view.locked) {
        this.stateMessage(
          el,
          translate("This remote is locked. Use the existing recovery process for devices that need to join again."),
        );
      }
    }
    if (this.errorMessage) this.errorLine(el, this.errorMessage);
    if (this.statusMessage) {
      el.createEl("p", { cls: "kagami-status-note", text: this.statusMessage, attr: { role: "status" } });
    }
    if (this.isRefreshing && !view) {
      el.createEl("p", {
        cls: "kagami-status-note",
        text: translate("Loading joined devices…"),
        attr: { role: "status" },
      });
    }

    if (view) {
      if (view.devices.length > 0) {
        const list = el.createEl("ul");
        list.setCssStyles({ display: "grid", gap: "var(--size-4-2)", listStyle: "none", margin: "0", padding: "0" });
        for (const device of view.devices) this.renderDevice(list, device, view, busy);
      } else if (!this.isRefreshing) {
        el.createEl("p", { text: translate("No joined devices are recorded on this remote.") });
      }
    }

    const controls = el.createDiv({ cls: "modal-button-container" });
    const refresh = controls.createEl("button", { text: translate("Refresh"), attr: { type: "button" } });
    refresh.disabled = busy;
    refresh.addEventListener("click", () => void this.refreshView());
    controls
      .createEl("button", { text: translate("Close"), attr: { type: "button" } })
      .addEventListener("click", () => this.close());
  }

  private renderDevice(list: HTMLElement, device: JoinedDeviceRow, view: JoinedDevicesView, busy: boolean) {
    const card = list.createEl("li");
    card.setCssStyles({
      display: "flex",
      flexDirection: "column",
      gap: "var(--size-4-2)",
      minWidth: "0",
      overflowWrap: "anywhere",
      border: "1px solid var(--background-modifier-border)",
      borderRadius: "var(--radius-m)",
      padding: "var(--size-4-3)",
    });
    const heading = card.createDiv({ cls: "op-flex" });
    heading.setCssStyles({ flexWrap: "wrap", justifyContent: "space-between", gap: "var(--size-4-2)" });
    const identity = heading.createDiv({ cls: "op-flex" });
    identity.setCssStyles({ flexWrap: "wrap", alignItems: "center", gap: "var(--size-4-2)", minWidth: "0" });
    const badge = (parent: HTMLElement, text: string, warning = false) => {
      const span = parent.createSpan({ cls: "flair", text });
      if (warning) span.setCssStyles({ color: "var(--text-warning)" });
    };
    if (device.self) badge(identity, translate("This device"));
    identity.createEl("code", { text: device.id }).setCssStyles({ overflowWrap: "anywhere", whiteSpace: "normal" });
    const badges = heading.createDiv({ cls: "op-flex" });
    badges.setCssStyles({ flexWrap: "wrap", alignItems: "center", gap: "var(--size-4-2)" });
    badge(badges, device.accepted ? translate("Accepted") : translate("Not accepted"));
    if (device.lockedOut) badge(badges, translate("Locked out"), true);

    if (device.self && device.lockedOut) {
      this.stateMessage(
        card,
        translate("This device has been locked out. Use the existing recovery process to join again."),
      );
    }

    const details = card.createEl("dl", { cls: "kagami-meta-grid" });
    const detail = (term: string, value: string) => {
      const row = details.createDiv();
      row.createEl("dt", { text: term });
      row.createEl("dd", { text: value });
    };
    detail(translate("Platform"), device.platform || translate("Unknown platform"));
    detail(translate("Plug-in version"), device.pluginVersion || translate("Not recorded"));
    detail(translate("App version"), device.appVersion || translate("Not recorded"));
    detail(translate("Last recorded"), formatLastConnected(device.lastConnected));

    if (device.self) return;
    if (this.confirmingId === device.id) {
      const confirm = card.createDiv({ cls: "op-warn-info" });
      confirm.createEl("p").createEl("strong", { text: translate("Forget this device record?") });
      confirm.createEl("p", { text: translate("This removes only this device's record from the remote.") });
      confirm.createEl("p", {
        text: translate("Forgetting the record does not delete Vault files or revoke credentials."),
      });
      confirm.createEl("p", {
        text: view.locked
          ? translate(
              "This remote is locked. If the device returns, use the existing recovery process to join it again.",
            )
          : translate("This remote is unlocked. A device that returns can register again."),
      });
      const actions = confirm.createDiv({ cls: "modal-button-container" });
      const cancel = actions.createEl("button", { text: translate("Cancel"), attr: { type: "button" } });
      cancel.disabled = busy;
      cancel.addEventListener("click", () => this.toggleConfirmation(device));
      const forget = actions.createEl("button", {
        cls: "mod-warning",
        text: translate("Forget device record"),
        attr: { type: "button" },
      });
      forget.disabled = busy;
      forget.addEventListener("click", () => void this.forgetDevice(device));
      return;
    }
    const actions = card.createDiv({ cls: "modal-button-container" });
    if (this.forgettingId === device.id) {
      actions.createSpan({ cls: "kagami-status-note", text: translate("Forgetting…"), attr: { role: "status" } });
    }
    const mute = actions.createEl("button", {
      text: device.versionNoticesHidden ? translate("Unmute version notices") : translate("Mute version notices"),
      attr: { type: "button" },
    });
    mute.disabled = busy;
    mute.addEventListener("click", () => void this.saveVersionNoticesHidden(device.id, !device.versionNoticesHidden));
    const moreLabel = translate("More actions for ${DEVICE}", { DEVICE: device.id });
    const more = actions.createEl("button", {
      cls: "kagami-icon-btn",
      attr: { type: "button", "aria-label": moreLabel, title: moreLabel, "aria-haspopup": "menu" },
    });
    setIcon(more, "more-horizontal");
    more.disabled = busy;
    more.addEventListener("click", () => this.openDeviceMenu(more, device));
  }
}

export function openJoinedDevicesModal(app: App, options: JoinedDevicesDialogOptions): Promise<void> {
  return new JoinedDevicesModal(app, options).openAndWait();
}
