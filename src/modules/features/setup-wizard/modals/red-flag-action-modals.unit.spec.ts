import { beforeEach, describe, expect, it, vi } from "bun:test";
import type {
  FetchEverythingResult,
  RebuildEverythingResult,
} from "@/modules/features/setup-wizard/dialogs/setup-dialog-types";

const controls = vi.hoisted(() => ({
  dropdowns: [] as ((value: string) => void)[],
  toggles: [] as ((value: boolean) => void)[],
  checks: [] as ((value: boolean) => void)[],
  buttons: [] as { disabled: boolean; warning: boolean; click: () => void }[],
}));

vi.mock("@/deps", () => ({
  App: class {},
  ConfirmationModal: class {
    contentEl = { createEl: vi.fn() };
    setTitle() {
      return this;
    }
    addCancelButton() {
      return this;
    }
    addCheckbox(_label: string, callback: (value: boolean) => void) {
      controls.checks.push(callback);
      return this;
    }
    addButton(build: (button: object) => void) {
      const state = { disabled: false, warning: false, click: () => {} };
      const button = {
        setButtonText: () => button,
        setCta: () => button,
        setWarning: () => {
          state.warning = true;
          return button;
        },
        setDisabled: (disabled: boolean) => {
          state.disabled = disabled;
          return button;
        },
        onClick: (click: () => void) => {
          state.click = click;
          return button;
        },
      };
      controls.buttons.push(state);
      build(button);
      return this;
    }
  },
  Setting: class {
    setName() {
      return this;
    }
    setDesc() {
      return this;
    }
    addDropdown(build: (dropdown: object) => void) {
      const dropdown = {
        addOptions: () => dropdown,
        onChange: (callback: (value: string) => void) => {
          controls.dropdowns.push(callback);
          return dropdown;
        },
      };
      build(dropdown);
      return this;
    }
    addToggle(build: (toggle: object) => void) {
      const toggle = {
        onChange: (callback: (value: boolean) => void) => {
          controls.toggles.push(callback);
          return toggle;
        },
      };
      build(toggle);
      return this;
    }
  },
}));
import { FetchEverythingModal, RebuildEverythingModal } from "./red-flag-action-modals";

beforeEach(() => {
  controls.dropdowns.length = 0;
  controls.toggles.length = 0;
  controls.checks.length = 0;
  controls.buttons.length = 0;
});

describe("Native recovery confirmations", () => {
  it.each(["identical", "independent", "unbalanced"] as const)(
    "retains the %s fetch mode and explicit backup choice",
    (vault) => {
      const resolve = vi.fn<(result: FetchEverythingResult) => void>();
      const modal = new FetchEverythingModal({} as never, resolve);
      expect(controls.buttons[0].disabled).toBe(true);
      controls.dropdowns[0](vault);
      expect(controls.buttons[0].disabled).toBe(true);
      controls.dropdowns[1]("unable_to_backup");
      expect(controls.buttons[0].disabled).toBe(true);
      controls.dropdowns[1]("backup_done");
      expect(controls.buttons[0].disabled).toBe(false);
      controls.toggles[0](true);
      controls.buttons[0].click();
      modal.onClose();
      expect(resolve).toHaveBeenCalledWith({ vault, backup: "backup_done", extra: { preventFetchingConfig: true } });
    },
  );

  it("returns explicit cancellation when fetch is dismissed", () => {
    const resolve = vi.fn();
    new FetchEverythingModal({} as never, resolve).onClose();
    expect(resolve).toHaveBeenCalledWith("cancelled");
  });

  it("requires explicit overwrite acknowledgement and a backup decision", () => {
    const resolve = vi.fn<(result: RebuildEverythingResult) => void>();
    const modal = new RebuildEverythingModal({} as never, resolve);
    expect(controls.buttons[0].warning).toBe(true);
    expect(controls.buttons[0].disabled).toBe(true);
    controls.dropdowns[0]("backup_skipped");
    expect(controls.buttons[0].disabled).toBe(true);
    controls.toggles[0](true);
    expect(controls.buttons[0].disabled).toBe(false);
    controls.toggles[0](false);
    expect(controls.buttons[0].disabled).toBe(true);
    controls.toggles[0](true);
    controls.buttons[0].click();
    modal.onClose();
    expect(resolve).toHaveBeenCalledWith({ backup: "backup_skipped", extra: { preventFetchingConfig: false } });
  });

  it("returns explicit cancellation when overwrite is dismissed", () => {
    const resolve = vi.fn();
    new RebuildEverythingModal({} as never, resolve).onClose();
    expect(resolve).toHaveBeenCalledWith("cancelled");
  });
});
