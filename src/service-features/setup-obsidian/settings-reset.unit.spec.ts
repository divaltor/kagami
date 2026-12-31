import { describe, expect, it, vi } from "bun:test";
import { createServiceContext } from "@vrtmrz/livesync-commonlib/context";
import { DEFAULT_SETTINGS } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { IAPIService } from "@vrtmrz/livesync-commonlib/compat/services/base/i-service";
import { MemoryValueStore } from "@vrtmrz/value-store";
import type { ObsidianServiceContext } from "@/modules/services/obsidian-service-context";
import { ObsidianSettingService } from "@/modules/services/obsidian-setting-service";
import { discardSettingsAndLocalDatabase } from "./settings-reset.ts";

type DiscardHost = Parameters<typeof discardSettingsAndLocalDatabase>[0];

async function createDiscardHost(options: {
  saveData?: (data: unknown) => Promise<void>;
  resetDatabase?: () => Promise<boolean>;
}) {
  const events: string[] = [];
  const secrets = new Map<string, string>([
    ["livesync-couchdb-password", "couch-secret"],
    ["livesync-e2ee-passphrase", "e2ee-secret"],
  ]);
  const context = createServiceContext() as unknown as ObsidianServiceContext;
  const saveData = vi.fn(options.saveData ?? (async () => undefined));
  let loaded = true;
  context.liveSyncPlugin = {
    loadData: vi.fn(async () => ({ ...DEFAULT_SETTINGS, isConfigured: true })),
    saveData: vi.fn(async (data: unknown) => {
      if (loaded) return;
      events.push(`save:isConfigured=${String((data as ObsidianLiveSyncSettings).isConfigured)}`);
      await saveData(data);
    }),
  } as unknown as ObsidianServiceContext["liveSyncPlugin"];
  (context as { app: unknown }).app = {
    secretStorage: {
      getSecret: (key: string) => secrets.get(key) ?? "",
      setSecret: (key: string, value: string) => secrets.set(key, value),
    },
  };
  const APIService = {
    addLog: () => undefined,
    getSystemVaultName: () => "vault",
    getAppID: () => "test-app",
  } as unknown as IAPIService;
  const setting = new ObsidianSettingService(context, { APIService, deviceValues: new MemoryValueStore() });
  await setting.loadSettings();
  loaded = false;

  const resetDatabase = vi.fn(async () => {
    events.push("resetDatabase");
    return options.resetDatabase ? await options.resetDatabase() : true;
  });
  const askSelectStringDialogue = vi.fn(async () => {
    events.push("askRestart");
    return "Restart Obsidian";
  });
  const performRestart = vi.fn(() => events.push("restart"));
  const host = {
    services: {
      appLifecycle: { setSuspended: vi.fn(), resetIsReady: vi.fn(), performRestart },
      database: { resetDatabase },
      setting,
      UI: { confirm: { askSelectStringDialogue } },
    },
  } as unknown as DiscardHost;
  return { host, events, secrets, setting, resetDatabase, askSelectStringDialogue, performRestart };
}

describe("discardSettingsAndLocalDatabase", () => {
  // Persisting unconfigured settings first guarantees the next launch offers setup even if the reset fails.
  it("persists unconfigured settings and clears secrets before resetting the database, then restarts", async () => {
    const { host, events, secrets, setting } = await createDiscardHost({});

    await discardSettingsAndLocalDatabase(host);

    expect(events).toEqual(["save:isConfigured=false", "resetDatabase", "restart"]);
    expect(setting.currentSettings().isConfigured).toBe(false);
    expect(secrets.get("livesync-couchdb-password")).toBe("");
    expect(secrets.get("livesync-e2ee-passphrase")).toBe("");
    expect(setting.currentSettings().couchDB_PASSWORD).toBe("");
    expect(setting.currentSettings().passphrase).toBe("");
  });

  // Destroying the database without persisted reset settings would lose data while leaving the Vault configured.
  it("leaves the local database intact and does not restart when the settings cannot be saved", async () => {
    const { host, resetDatabase, performRestart, askSelectStringDialogue } = await createDiscardHost({
      saveData: async () => {
        throw new Error("disk full");
      },
    });

    await discardSettingsAndLocalDatabase(host);

    expect(resetDatabase).not.toHaveBeenCalled();
    expect(askSelectStringDialogue).not.toHaveBeenCalled();
    expect(performRestart).not.toHaveBeenCalled();
  });

  // The user must learn the local database may still hold data before Obsidian restarts.
  it("asks the user before restarting when the database reset does not complete", async () => {
    const { host, events } = await createDiscardHost({ resetDatabase: async () => false });

    await discardSettingsAndLocalDatabase(host);

    expect(events).toEqual(["save:isConfigured=false", "resetDatabase", "askRestart", "restart"]);
  });
});
