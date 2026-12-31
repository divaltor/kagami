import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
  EVENT_REQUEST_RELOAD_SETTING_TAB,
  EVENT_SETTING_SAVED,
} from "@vrtmrz/livesync-commonlib/compat/events/core-events";
import { SettingService } from "@vrtmrz/livesync-commonlib/compat/services/base/setting-service";
import type { SettingServiceDependencies } from "@vrtmrz/livesync-commonlib/compat/services/base/setting-service";
import type { ObsidianServiceContext } from "@/modules/services/obsidian-service-context";
import { EVENT_SYNC_GUARD_PREFERENCES_CHANGED } from "@/common/events.ts";
import { z } from "zod";

export type SyncGuardSettings = {
  syncGuardEnabled: boolean;
  syncGuardMinimumFiles: number;
};

export type SyncGuardSettingKey = keyof SyncGuardSettings;

export const DEFAULT_SYNC_GUARD_SETTINGS: Readonly<SyncGuardSettings> = {
  syncGuardEnabled: false,
  syncGuardMinimumFiles: 20,
};

export function isSyncGuardSettingKey(key: string): key is SyncGuardSettingKey {
  return key === "syncGuardEnabled" || key === "syncGuardMinimumFiles";
}

/** Access the Obsidian host preferences from a service exposed through the shared hub type. */
export function getSyncGuardSettings(setting: SettingService<ObsidianServiceContext>): Readonly<SyncGuardSettings> {
  return (setting as ObsidianSettingService<ObsidianServiceContext>).syncGuardSettings;
}

export async function setSyncGuardSetting<K extends SyncGuardSettingKey>(
  setting: SettingService<ObsidianServiceContext>,
  key: K,
  value: SyncGuardSettings[K],
): Promise<void> {
  await (setting as ObsidianSettingService<ObsidianServiceContext>).setSyncGuardSetting(key, value);
}

const persistedSyncGuardFields = {
  syncGuardEnabled: z.boolean().optional().catch(undefined),
  // Older builds accepted fractional persisted thresholds. New edits remain integral.
  syncGuardMinimumFiles: z.number().min(1).optional().catch(undefined),
};
const obsidianSettingsDataSchema = z.looseObject(persistedSyncGuardFields);
const syncGuardPreferencesSchema = z.object(persistedSyncGuardFields);
const syncGuardEditSchema = z.object({
  syncGuardEnabled: z.boolean(),
  syncGuardMinimumFiles: z.int().min(1),
});

export function normaliseObsidianSettingsData(data: unknown) {
  return obsidianSettingsDataSchema.safeParse(data).data;
}

export class ObsidianSettingService<T extends ObsidianServiceContext> extends SettingService<T> {
  getCouchDBPassword(): string {
    return this.context.app?.secretStorage?.getSecret("livesync-couchdb-password") || this.settings.couchDB_PASSWORD;
  }

  getE2EEPassphrase(): string {
    return this.context.app?.secretStorage?.getSecret("livesync-e2ee-passphrase") || this.settings.passphrase;
  }

  setCouchDBPassword(value: string): void {
    this.context.app?.secretStorage?.setSecret("livesync-couchdb-password", value);
    this.settings.couchDB_PASSWORD = value;
  }

  setE2EEPassphrase(value: string): void {
    this.context.app?.secretStorage?.setSecret("livesync-e2ee-passphrase", value);
    this.settings.passphrase = value;
  }

  private _syncGuardSettings: SyncGuardSettings = { ...DEFAULT_SYNC_GUARD_SETTINGS };
  private legacySyncGuardSettings: Partial<SyncGuardSettings> = {};

  get syncGuardSettings(): Readonly<SyncGuardSettings> {
    return this._syncGuardSettings;
  }

  constructor(context: T, dependencies: SettingServiceDependencies) {
    super(context, dependencies);
    this.onSettingSaved.addHandler((settings) => {
      this.context.events.emitEvent(EVENT_SETTING_SAVED, settings);
      return Promise.resolve(true);
    });
    this.onSettingLoaded.addHandler((_settings) => {
      this.context.events.emitEvent(EVENT_REQUEST_RELOAD_SETTING_TAB);
      return Promise.resolve(true);
    });
  }

  override async loadSettings(): Promise<void> {
    await super.loadSettings();
    // Resolve after Commonlib has decrypted and activated legacy connection settings.
    this.settings.couchDB_PASSWORD = this.getCouchDBPassword();
    this.settings.passphrase = this.getE2EEPassphrase();
    const storedEnabled = await this.config.getObject("syncGuardEnabled");
    const storedMinimumFiles = await this.config.getObject("syncGuardMinimumFiles");
    const stored = syncGuardPreferencesSchema.parse({
      syncGuardEnabled: storedEnabled,
      syncGuardMinimumFiles: storedMinimumFiles,
    });
    const enabled = stored.syncGuardEnabled ?? this.legacySyncGuardSettings.syncGuardEnabled;
    const minimumFiles = stored.syncGuardMinimumFiles ?? this.legacySyncGuardSettings.syncGuardMinimumFiles;

    this._syncGuardSettings = {
      syncGuardEnabled: enabled ?? DEFAULT_SYNC_GUARD_SETTINGS.syncGuardEnabled,
      syncGuardMinimumFiles: minimumFiles ?? DEFAULT_SYNC_GUARD_SETTINGS.syncGuardMinimumFiles,
    };
    if (storedEnabled === undefined && enabled !== undefined) {
      await this.config.setObject("syncGuardEnabled", enabled);
    }
    if (storedMinimumFiles === undefined && minimumFiles !== undefined) {
      await this.config.setObject("syncGuardMinimumFiles", minimumFiles);
    }
  }

  async setSyncGuardSetting<K extends SyncGuardSettingKey>(key: K, value: SyncGuardSettings[K]): Promise<void> {
    const parsed = syncGuardEditSchema.shape[key].safeParse(value);
    if (!parsed.success) {
      if (key === "syncGuardMinimumFiles") throw new RangeError("SyncGuard minimum files must be a positive integer");
      throw new TypeError("Expected a toggle value");
    }
    if (this._syncGuardSettings[key] === parsed.data) return;
    await this.config.setObject(key, parsed.data);
    this._syncGuardSettings = { ...this._syncGuardSettings, [key]: parsed.data };
    // These preferences change only the workspace overlay. Re-applying all
    // replication settings would unnecessarily interrupt an active sync.
    this.context.events.emitEvent(EVENT_SYNC_GUARD_PREFERENCES_CHANGED);
  }

  protected override async saveData(data: ObsidianLiveSyncSettings): Promise<void> {
    const persisted: Record<string, unknown> = { ...data };
    delete persisted.syncGuardEnabled;
    delete persisted.syncGuardMinimumFiles;
    return await this.context.liveSyncPlugin.saveData(persisted);
  }
  protected override async loadData() {
    const data = normaliseObsidianSettingsData(await this.context.liveSyncPlugin.loadData());
    if (!data) return;
    const { syncGuardEnabled, syncGuardMinimumFiles, ...persisted } = data;
    this.legacySyncGuardSettings = { syncGuardEnabled, syncGuardMinimumFiles };
    return persisted;
  }
}
