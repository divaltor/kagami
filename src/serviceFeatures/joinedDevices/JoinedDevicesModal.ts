import { Modal, setIcon } from "@/deps";
import type { App } from "@/deps";
import { $msg as translate } from "@/common/translation";
import type { JoinedDeviceRow, JoinedDevicesDialogOptions, JoinedDevicesView } from "./types";

const LOAD_ERROR =
  "The device information could not be loaded. Close this dialogue and open Joined devices again if the remote configuration has changed.";

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function formatLastConnected(timestamp: number | undefined): string {
  if (timestamp === undefined || !Number.isFinite(timestamp) || timestamp <= 0) return translate("Not recorded");
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return translate("Not recorded");
  return date.toLocaleString();
}

function formatRelativeTime(timestamp: number | undefined, isSelf: boolean): string {
  if (timestamp === undefined || !Number.isFinite(timestamp) || timestamp <= 0) {
    return isSelf ? "Now" : translate("Not recorded");
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return translate("Not recorded");
  const diffMs = Date.now() - timestamp;
  if (diffMs < 60_000) return "Just now";
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} d ago`;
  return `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]}`;
}

function platformIconName(platform: string | undefined): string {
  const normalized = (platform ?? "").trim().toLowerCase();
  if (normalized === "macos" || normalized === "darwin" || normalized === "windows" || normalized === "win32") {
    return "laptop";
  }
  if (normalized === "ios" || normalized === "android") return "smartphone";
  if (normalized === "ipados") return "tablet";
  if (normalized === "linux") return "monitor";
  return "help-circle";
}

function formatPlatform(platform: string | undefined): string {
  const trimmed = (platform ?? "").trim();
  if (!trimmed) return translate("Unknown platform");
  const lower = trimmed.toLowerCase();
  if (lower === "macos") return "macOS";
  if (lower === "ios") return "iOS";
  if (lower === "ipados") return "iPadOS";
  if (lower === "android") return "Android";
  if (lower === "windows") return "Windows";
  if (lower === "linux") return "Linux";
  return trimmed;
}

/** Lists the devices recorded by the active remote with an expandable detail inspector. */
export class JoinedDevicesModal extends Modal {
  private view?: JoinedDevicesView;
  private isRefreshing = false;
  private selectedId?: string;
  private confirmingId?: string;
  private forgettingId?: string;
  private savingPreferenceId?: string;
  private statusMessage = "";
  private errorMessage = "";
  private preferenceError = "";
  private preferenceFeedback?: { id: string; text: string };
  private feedbackTimer?: number;
  private aboutOpen = false;
  private pendingFocusSelector?: string;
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
    if (this.feedbackTimer !== undefined) {
      window.clearTimeout(this.feedbackTimer);
      this.feedbackTimer = undefined;
    }
    this.options.cancel();
    this.contentEl.empty();
    this.resolve?.();
    this.resolve = undefined;
  }

  private clearFeedbackTimer() {
    if (this.feedbackTimer !== undefined) {
      window.clearTimeout(this.feedbackTimer);
      this.feedbackTimer = undefined;
    }
  }

  private setPreferenceFeedback(id: string, text: string) {
    this.clearFeedbackTimer();
    this.preferenceFeedback = { id, text };
    this.feedbackTimer = window.setTimeout(() => {
      this.feedbackTimer = undefined;
      if (this.disposed) return;
      this.preferenceFeedback = undefined;
      this.render();
    }, 1600);
  }

  private async saveVersionNoticesHidden(id: string, hidden: boolean) {
    if (this.disposed || this.busy) return;
    this.savingPreferenceId = id;
    this.preferenceError = "";
    this.pendingFocusSelector = `[data-device-switch="${CSS.escape(id)}"]`;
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
      this.setPreferenceFeedback(id, hidden ? "Muted" : "Enabled");
      this.savingPreferenceId = undefined;
      await this.refreshView();
    } catch {
      if (!this.disposed) {
        this.preferenceError = translate("The notification preference could not be saved. Try again.");
      }
    } finally {
      if (!this.disposed) {
        this.savingPreferenceId = undefined;
        this.pendingFocusSelector = `[data-device-switch="${CSS.escape(id)}"]`;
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
      if (this.selectedId && !view.devices.some((device) => device.id === this.selectedId)) {
        this.selectedId = undefined;
        this.confirmingId = undefined;
      }
    } catch {
      if (!this.disposed) this.errorMessage = translate(LOAD_ERROR);
    } finally {
      if (!this.disposed) {
        this.isRefreshing = false;
        this.render();
      }
    }
  }

  private toggleSelection(device: JoinedDeviceRow) {
    if (this.disposed) return;
    const nextSelected = this.selectedId === device.id ? undefined : device.id;
    this.selectedId = nextSelected;
    if (this.confirmingId && this.confirmingId !== nextSelected) {
      this.confirmingId = undefined;
    }
    this.pendingFocusSelector = `[data-device-row="${CSS.escape(device.id)}"]`;
    this.render();
  }

  private toggleConfirmation(device: JoinedDeviceRow) {
    if (this.disposed || this.busy || device.self) return;
    const entering = this.confirmingId !== device.id;
    this.confirmingId = entering ? device.id : undefined;
    this.errorMessage = "";
    this.statusMessage = "";
    this.pendingFocusSelector = entering
      ? `[data-device-cancel="${CSS.escape(device.id)}"]`
      : `[data-device-forget-trigger="${CSS.escape(device.id)}"]`;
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
        this.selectedId = undefined;
        await this.refreshView(true);
      } else if (result === "not-found") {
        this.statusMessage = translate("The device record was already absent.");
        this.selectedId = undefined;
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
    const p = parent.createEl("p", { cls: "op-warn-info kagami-device-banner", text });
    return p;
  }

  private errorLine(parent: HTMLElement, text: string) {
    parent.createEl("p", { cls: "kagami-device-error mod-warning", text, attr: { role: "alert" } });
  }

  private render() {
    if (this.disposed) return;
    const el = this.contentEl;
    el.empty();
    el.addClass("kagami-devices-modal");
    const busy = this.busy;
    const view = this.view;

    el.createEl("p", {
      cls: "setting-item-description kagami-devices-lead",
      text: "Devices recorded by this remote, not live online status. Select a device for details.",
    });

    const about = el.createEl("details", { cls: "kagami-form-details kagami-devices-about" });
    about.open = this.aboutOpen;
    about.addEventListener("toggle", () => {
      this.aboutOpen = about.open;
    });
    const summary = about.createEl("summary");
    setIcon(summary.createSpan({ cls: "kagami-form-details-icon", attr: { "aria-hidden": "true" } }), "chevron-right");
    summary.createSpan({ text: "About version compatibility" });
    const aboutBody = about.createDiv({ cls: "kagami-devices-about-body" });
    aboutBody.createEl("p", {
      text: "Synchronisation between different plug-in versions is generally safe unless the connection is explicitly blocked. However, it may be less efficient or use more storage.",
    });
    aboutBody.createEl("p", {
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
      el.createEl("p", { cls: "kagami-device-status", text: this.statusMessage, attr: { role: "status" } });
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
        const list = el.createEl("ul", { cls: "kagami-devices-list" });
        if (this.isRefreshing) list.addClass("is-refreshing");
        for (const device of view.devices) this.renderDevice(list, device, view, busy);
      } else if (!this.isRefreshing) {
        const empty = el.createDiv({ cls: "kagami-devices-empty" });
        const emptyIcon = empty.createSpan({ cls: "kagami-devices-empty-icon", attr: { "aria-hidden": "true" } });
        setIcon(emptyIcon, "monitor-smartphone");
        empty.createEl("strong", { text: translate("No joined devices are recorded on this remote.") });
        empty.createEl("p", {
          cls: "setting-item-description",
          text: "Devices appear here after they synchronise with this remote. The list shows recorded information, not whether a device is online now.",
        });
      }
    }

    const controls = el.createDiv({ cls: "modal-button-container kagami-devices-footer" });
    if (view && view.devices.length > 0) {
      const countText = view.devices.length === 1 ? "1 device recorded" : `${view.devices.length} devices recorded`;
      controls.createSpan({ cls: "kagami-devices-count", text: countText });
    }
    const refresh = controls.createEl("button", {
      text: this.isRefreshing ? "Refreshing…" : translate("Refresh"),
      attr: { type: "button" },
    });
    refresh.disabled = busy;
    refresh.addEventListener("click", () => void this.refreshView());
    controls
      .createEl("button", { cls: "mod-cta", text: translate("Close"), attr: { type: "button" } })
      .addEventListener("click", () => this.close());

    if (this.pendingFocusSelector) {
      const target = el.querySelector<HTMLElement>(this.pendingFocusSelector);
      this.pendingFocusSelector = undefined;
      target?.focus();
    }
  }

  private renderDevice(list: HTMLElement, device: JoinedDeviceRow, view: JoinedDevicesView, busy: boolean) {
    const isSelected = this.selectedId === device.id;
    const inspectorId = `kagami-device-inspector-${device.id.replace(/[^a-zA-Z0-9_-]/gu, "_")}`;
    const item = list.createEl("li", { cls: "kagami-device-item" });

    const row = item.createEl("button", {
      cls: "kagami-device-row",
      attr: {
        type: "button",
        "aria-expanded": String(isSelected),
        "aria-controls": inspectorId,
        "data-device-row": device.id,
      },
    });
    row.addEventListener("click", () => this.toggleSelection(device));

    const icon = row.createSpan({ cls: "kagami-device-platform-icon", attr: { "aria-hidden": "true" } });
    setIcon(icon, platformIconName(device.platform));

    const identity = row.createSpan({ cls: "kagami-device-identity" });
    identity.createSpan({ cls: "kagami-device-id", text: device.id, attr: { title: device.id } });
    if (device.self) {
      identity.createSpan({ cls: "kagami-device-pill kagami-device-pill--self", text: translate("This device") });
    }
    if (device.versionNoticesHidden) {
      const mutedIcon = identity.createSpan({
        cls: "kagami-device-muted-icon",
        attr: { "aria-label": "Version notices muted", title: "Version notices muted" },
      });
      setIcon(mutedIcon, "bell-off");
    }

    const status = row.createSpan({ cls: "kagami-device-state" });
    if (device.lockedOut) {
      status.addClass("is-warning");
      status.createSpan({ cls: "kagami-device-dot", attr: { "aria-hidden": "true" } });
      status.createSpan({ text: translate("Locked out") });
    } else if (!device.accepted) {
      status.addClass("is-warning");
      status.createSpan({ cls: "kagami-device-dot", attr: { "aria-hidden": "true" } });
      status.createSpan({ text: translate("Not accepted") });
    } else {
      status.addClass("is-ok");
      status.createSpan({ cls: "kagami-device-dot", attr: { "aria-hidden": "true" } });
      status.createSpan({ text: translate("Accepted") });
    }

    row.createSpan({
      cls: "kagami-device-time",
      text: formatRelativeTime(device.lastConnected, device.self),
      attr: { title: formatLastConnected(device.lastConnected) },
    });

    const chevron = row.createSpan({ cls: "kagami-device-chevron", attr: { "aria-hidden": "true" } });
    setIcon(chevron, "chevron-right");

    if (!isSelected) return;

    const inspector = item.createDiv({ cls: "kagami-device-inspector", attr: { id: inspectorId } });

    if (device.id.length > 18) {
      const idBlock = inspector.createDiv({ cls: "kagami-device-full-id" });
      idBlock.createSpan({ cls: "kagami-device-spec-label", text: "Device ID" });
      idBlock.createEl("code", { text: device.id });
    }

    const details = inspector.createEl("dl", { cls: "kagami-device-spec" });
    const detail = (term: string, value: string) => {
      const cell = details.createDiv();
      cell.createEl("dt", { text: term });
      cell.createEl("dd", { text: value });
    };
    detail(translate("Platform"), formatPlatform(device.platform));
    detail(translate("Plug-in version"), device.pluginVersion || translate("Not recorded"));
    detail(translate("App version"), device.appVersion || translate("Not recorded"));
    detail(translate("Last recorded"), formatLastConnected(device.lastConnected));

    if (device.self && device.lockedOut) {
      this.stateMessage(
        inspector,
        translate("This device has been locked out. Use the existing recovery process to join again."),
      );
    }

    if (device.self) {
      inspector.createEl("p", {
        cls: "setting-item-description kagami-device-self-note",
        text: "This is the device you are using. Its own record cannot be muted or forgotten here.",
      });
      return;
    }

    const noticeRow = inspector.createDiv({ cls: "kagami-device-control-row" });
    const noticeInfo = noticeRow.createDiv({ cls: "kagami-device-control-info" });
    const switchLabelId = `${inspectorId}-notices-label`;
    noticeInfo.createDiv({
      cls: "kagami-device-control-title",
      text: "Version mismatch notices",
      attr: { id: switchLabelId },
    });
    noticeInfo.createDiv({
      cls: "setting-item-description",
      text: "Saved only for this Vault on this device. Compatibility checks remain enabled.",
    });
    const noticeAction = noticeRow.createDiv({ cls: "kagami-device-control-action" });
    if (this.savingPreferenceId === device.id) {
      noticeAction.createSpan({ cls: "kagami-status-note", text: "Saving…", attr: { role: "status" } });
    } else if (this.preferenceFeedback?.id === device.id) {
      noticeAction.createSpan({
        cls: "kagami-device-feedback",
        text: this.preferenceFeedback.text,
        attr: { role: "status" },
      });
    }
    const noticesEnabled = !device.versionNoticesHidden;
    const toggleBtn = noticeAction.createEl("button", {
      cls: `checkbox-container kagami-device-switch${noticesEnabled ? " is-enabled" : ""}`,
      attr: {
        type: "button",
        role: "switch",
        "aria-checked": String(noticesEnabled),
        "aria-labelledby": switchLabelId,
        "data-device-switch": device.id,
      },
    });
    toggleBtn.disabled = busy;
    toggleBtn.addEventListener("click", () => void this.saveVersionNoticesHidden(device.id, noticesEnabled));

    if (this.confirmingId === device.id) {
      const confirm = inspector.createDiv({ cls: "kagami-device-confirm" });
      confirm.createEl("p").createEl("strong", { text: translate("Forget this device record?") });
      confirm.createEl("p", {
        text: `${translate("This removes only this device's record from the remote.")} ${translate("Forgetting the record does not delete Vault files or revoke credentials.")}`,
      });
      confirm.createEl("p", {
        text: view.locked
          ? translate(
              "This remote is locked. If the device returns, use the existing recovery process to join it again.",
            )
          : translate("This remote is unlocked. A device that returns can register again."),
      });
      const actions = confirm.createDiv({ cls: "modal-button-container kagami-device-confirm-actions" });
      const cancel = actions.createEl("button", {
        text: translate("Cancel"),
        attr: { type: "button", "data-device-cancel": device.id },
      });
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

    const dangerRow = inspector.createDiv({ cls: "kagami-device-danger-row" });
    const dangerInfo = dangerRow.createDiv({ cls: "kagami-device-control-info" });
    dangerInfo.createDiv({ cls: "kagami-device-control-title", text: translate("Forget device record") });
    dangerInfo.createDiv({
      cls: "setting-item-description",
      text: "Removes only this device's record from the remote.",
    });
    const dangerAction = dangerRow.createDiv({ cls: "kagami-device-control-action" });
    if (this.forgettingId === device.id) {
      dangerAction.createSpan({ cls: "kagami-status-note", text: translate("Forgetting…"), attr: { role: "status" } });
    }
    const forgetBtn = dangerAction.createEl("button", {
      cls: "kagami-danger-btn",
      attr: { type: "button", "data-device-forget-trigger": device.id },
    });
    const trashIcon = forgetBtn.createSpan({ cls: "kagami-btn-icon", attr: { "aria-hidden": "true" } });
    setIcon(trashIcon, "trash-2");
    forgetBtn.createSpan({ text: translate("Forget device record") });
    forgetBtn.disabled = busy;
    forgetBtn.addEventListener("click", () => this.toggleConfirmation(device));
  }
}

export function openJoinedDevicesModal(app: App, options: JoinedDevicesDialogOptions): Promise<void> {
  return new JoinedDevicesModal(app, options).openAndWait();
}
