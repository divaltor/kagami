import { afterEach, describe, expect, it, vi } from "bun:test";
import { DEFAULT_SETTINGS } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { SettingDefinitionItem, SettingDefinitionPage, SettingDefinitionGroup } from "obsidian";
import { ObsidianSettingService } from "@/modules/services/obsidian-setting-service";

vi.mock("@/deps", () => ({
  PluginSettingTab: class {
    constructor(readonly app: unknown) {}
    update = vi.fn();
  },
  App: class {},
  Modal: class {},
  Notice: class {},
  Platform: { isMobile: false },
}));
vi.mock("@/modules/features/setup-manager", () => ({
  SetupManager: class {},
  UserMode: { ExistingUser: "existing-user" },
}));
vi.mock("@/modules/features/setup-wizard/modals/setup-modal", () => ({ fixServerSettings: vi.fn() }));
vi.mock("@/modules/features/setup-wizard/modals/initialisation-confirm-modal", () => ({ confirmAction: vi.fn() }));
vi.mock("@/modules/core-obsidian/ui/obsidian-settings", () => ({ closeObsidianSettings: vi.fn() }));
vi.mock("@/modules/core-obsidian/ui/dialogs", () => ({ attachPasswordToggle: vi.fn() }));
vi.mock("@/modules/features/log/log-pane-view", () => ({ VIEW_TYPE_LOG: "log-log" }));
vi.mock("@/features/vault-plugin-sync/vault-plugin-sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/vault-plugin-sync/vault-plugin-sync")>()),
  discoverInstalledPlugins: vi.fn(() => [
    { id: "calendar", name: "Calendar", version: "1.5.0", enabled: true },
    { id: "tasks", name: "Tasks", version: "7.0.0", enabled: false },
  ]),
}));
import { ObsidianLiveSyncSettingTab } from "./obsidian-livesync-setting-tab";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function fixture(configured = true) {
  const settings = {
    ...structuredClone(DEFAULT_SETTINGS),
    isConfigured: configured,
    couchDB_URI: "https://sync.example",
    couchDB_DBNAME: "notes",
    couchDB_USER: "user",
  };
  const setting = {
    saveSettingData: vi.fn(async () => {}),
    getCouchDBPassword: () => settings.couchDB_PASSWORD,
    getE2EEPassphrase: () => settings.passphrase,
    setCouchDBPassword: vi.fn((value: string) => {
      settings.couchDB_PASSWORD = value;
    }),
    setE2EEPassphrase: vi.fn((value: string) => {
      settings.passphrase = value;
    }),
    syncGuardSettings: { syncGuardEnabled: false, syncGuardMinimumFiles: 20 },
  };
  const services = { setting, control: { applySettings: vi.fn() } };
  const applySettingsWithInitialisationChoice = vi.fn(async () => ({ result: "cancelled" }));
  const plugin = {
    register: (cleanup: () => void) => {
      cleanups.push(cleanup);
    },
    core: { settings, services, getModule: () => ({ applySettingsWithInitialisationChoice }) },
  };
  const tab = new ObsidianLiveSyncSettingTab({ vault: { configDir: ".obsidian" } } as never, plugin as never);
  return { tab, settings, setting, services, applySettingsWithInitialisationChoice };
}

function group(items: SettingDefinitionItem[], heading: string): SettingDefinitionGroup {
  const found = items.find((item) => "heading" in item && item.heading === heading);
  if (!found || !("heading" in found)) throw new Error(`Missing group ${heading}`);
  return found;
}
function page(items: SettingDefinitionItem[], name: string): SettingDefinitionPage {
  const found = items.find((item) => "type" in item && item.type === "page" && item.name === name);
  if (!found || !("type" in found) || found.type !== "page") throw new Error(`Missing page ${name}`);
  return found;
}

describe("Native declarative settings", () => {
  it.each([false, true])("has exactly 4 task groups (configured: %s)", (configured) => {
    const { tab } = fixture(configured);
    expect(tab.getSettingDefinitions().map((item) => ("heading" in item ? item.heading : undefined))).toEqual([
      configured ? "Connection" : "Set up sync",
      "Sync",
      "What to sync",
      "Safety and maintenance",
    ]);
    expect(Object.hasOwn(ObsidianLiveSyncSettingTab.prototype, "display")).toBe(false);
  });

  it("discovers separate plug-in toggles and saves the shared vault sync patch", async () => {
    const { tab, settings, setting } = fixture();
    const vault = page(group(tab.getSettingDefinitions(), "What to sync").items ?? [], "Vault and plugin sync");
    expect(group(vault.items ?? [], "Community plugins").items?.map((item) => item.name)).toEqual([
      "Calendar",
      "Tasks",
    ]);
    await tab.setControlValue("obsidianSettings", true);
    await tab.setControlValue("plugin:tasks", true);
    expect(settings.syncInternalFiles).toBe(true);
    expect(settings.usePluginSync).toBe(false);
    expect(settings.syncInternalFilesTargetPatterns).toContain("tasks");
    expect(settings.syncInternalFilesIgnorePatterns).toContain("workspace");
    expect(setting.saveSettingData).toHaveBeenCalledTimes(2);
    expect(typeof vault.displayValue === "function" ? vault.displayValue() : "").toBe("Settings + 1 plugin");
    await tab.setControlValue("plugin:tasks", false);
    expect(settings.syncInternalFilesTargetPatterns).not.toContain("tasks");
  });

  it.each(["LIVESYNC", "PERIODIC", "ONEVENTS"])(
    "applies %s sync mode without leaving the other mode enabled",
    async (mode) => {
      const { tab, settings, services } = fixture();
      await tab.setControlValue("syncMode", mode);
      expect(settings.liveSync).toBe(mode === "LIVESYNC");
      expect(settings.periodicReplication).toBe(mode === "PERIODIC");
      expect(services.control.applySettings).toHaveBeenCalledOnce();
    },
  );

  it.each(["auto-merge", "newer", "ask"])("maps %s conflict policy", async (policy) => {
    const { tab, settings } = fixture();
    await tab.setControlValue("conflictResolution", policy);
    expect(settings.resolveConflictsByNewerFile).toBe(policy === "newer");
    expect(settings.disableMarkdownAutoMerge).toBe(policy === "ask");
  });

  it("updates all event triggers together", async () => {
    const { tab, settings } = fixture();
    await tab.setControlValue("syncOnEvents", true);
    expect([settings.syncOnStart, settings.syncOnSave, settings.syncOnFileOpen]).toEqual([true, true, true]);
  });

  it("keeps encryption changes unapplied when initialisation is cancelled", async () => {
    const { tab, settings, applySettingsWithInitialisationChoice, setting } = fixture();
    const before = settings.encrypt;
    settings.passphrase = "test-passphrase";
    await tab.setControlValue("encrypt", !before);
    expect(applySettingsWithInitialisationChoice).toHaveBeenCalledOnce();
    expect(settings.encrypt).toBe(before);
    expect(setting.saveSettingData).not.toHaveBeenCalled();
  });

  it("uses password helpers without storing a secret ID as the password", async () => {
    const { tab, setting, settings } = fixture();
    await tab.setControlValue("couchDB_PASSWORD", "actual-password");
    expect(setting.setCouchDBPassword).toHaveBeenCalledWith("actual-password");
    expect(settings.couchDB_PASSWORD).toBe("actual-password");
  });

  it("updates the same active connection instead of creating a profile per edit", async () => {
    const { tab, settings } = fixture();
    await tab.setControlValue("couchDB_PASSWORD", "first-password");
    const id = settings.activeConfigurationId;
    await tab.setControlValue("couchDB_URI", "https://other.example");
    await tab.setControlValue("couchDB_PASSWORD", "second-password");
    expect(settings.activeConfigurationId).toBe(id);
    expect(Object.keys(settings.remoteConfigurations)).toEqual([id]);
    expect(settings.remoteConfigurations[id].uri).toContain("other.example");
  });

  it("restores runtime fields and leaves SecretStorage unchanged when saving fails", async () => {
    const { tab, settings, setting } = fixture();
    const previous = settings.couchDB_PASSWORD;
    setting.saveSettingData.mockRejectedValueOnce(new Error("Disk full"));
    await expect(tab.setControlValue("couchDB_PASSWORD", "unsaved")).rejects.toThrow("Disk full");
    expect(settings.couchDB_PASSWORD).toBe(previous);
    expect(setting.setCouchDBPassword).not.toHaveBeenCalled();
  });

  it.each([4, 5001, Number.NaN])("rejects invalid periodic interval %s", async (interval) => {
    const { tab, setting } = fixture();
    await expect(tab.setControlValue("periodicReplicationInterval", interval)).rejects.toThrow();
    expect(setting.saveSettingData).not.toHaveBeenCalled();
  });

  it("exposes streamlined Maintenance and troubleshooting groups without legacy actions", () => {
    const { tab } = fixture();
    const maintenance = page(
      group(tab.getSettingDefinitions(), "Safety and maintenance").items ?? [],
      "Maintenance and troubleshooting",
    );
    const items = maintenance.items ?? [];
    expect(items.flatMap((item) => ("heading" in item ? [item.heading] : []))).toEqual([
      "Sync recovery",
      "Storage",
      "Diagnostics",
    ]);
    expect(group(items, "Sync recovery").items?.map((item) => item.name)).toEqual([
      "Download everything from server",
      "Overwrite server with this vault",
      "Lock server",
    ]);
    expect(group(items, "Storage").items?.map((item) => item.name)).toEqual([
      "Reclaim server space",
      "Reset settings and local database",
    ]);
    expect(group(items, "Diagnostics").items?.map((item) => item.name)).toEqual([
      "Inspect database integrity",
      "Show log",
      "Copy diagnostic report",
      "Verbose logging",
    ]);
  });

  it("persists editable ignore list patterns and rejects invalid expressions", async () => {
    const { tab, settings } = fixture();
    settings.syncIgnoreRegEx = "^private/" as typeof settings.syncIgnoreRegEx;
    await tab.setControlValue("ignore:0", "^archive/");
    expect<string>(settings.syncIgnoreRegEx).toBe("^archive/");
    await expect(tab.setControlValue("ignore:0", "[")).rejects.toThrow();
    expect<string>(settings.syncIgnoreRegEx).toBe("^archive/");
  });
});

describe("SecretStorage compatibility", () => {
  function service(secrets?: Map<string, string>) {
    const settings = { ...DEFAULT_SETTINGS, couchDB_PASSWORD: "legacy-password", passphrase: "legacy-passphrase" };
    const instance = Object.create(ObsidianSettingService.prototype) as ObsidianSettingService<never>;
    Object.defineProperty(instance, "context", {
      value: {
        app: secrets
          ? {
              secretStorage: {
                getSecret: (key: string) => secrets.get(key) ?? null,
                setSecret: (key: string, value: string) => {
                  secrets.set(key, value);
                },
              },
            }
          : {},
      },
    });
    Object.defineProperty(instance, "settings", { value: settings });
    return { instance, settings };
  }
  it("uses existing data.json values when storage is unavailable", () => {
    const { instance, settings } = service();
    expect(instance.getCouchDBPassword()).toBe("legacy-password");
    expect(instance.getE2EEPassphrase()).toBe("legacy-passphrase");
    instance.setCouchDBPassword("updated");
    expect(settings.couchDB_PASSWORD).toBe("updated");
  });
  it("uses existing data.json values when storage is empty", () => {
    const { instance } = service(new Map());
    expect(instance.getCouchDBPassword()).toBe("legacy-password");
    expect(instance.getE2EEPassphrase()).toBe("legacy-passphrase");
  });
  it("prefers saved secrets and synchronises writes with runtime settings", () => {
    const secrets = new Map([
      ["livesync-couchdb-password", "stored-password"],
      ["livesync-e2ee-passphrase", "stored-passphrase"],
    ]);
    const { instance, settings } = service(secrets);
    expect(instance.getCouchDBPassword()).toBe("stored-password");
    expect(instance.getE2EEPassphrase()).toBe("stored-passphrase");
    instance.setE2EEPassphrase("new-passphrase");
    instance.setCouchDBPassword("");
    expect(secrets.get("livesync-e2ee-passphrase")).toBe("new-passphrase");
    expect(settings.passphrase).toBe("new-passphrase");
    expect(settings.couchDB_PASSWORD).toBe("");
    expect(instance.getCouchDBPassword()).toBe("");
  });
});
