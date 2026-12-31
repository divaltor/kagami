import { Component, Notice, Platform, PluginSettingTab } from "@/deps";
import type { App, Plugin } from "@/deps";
import type {
  SettingDefinitionControl,
  SettingDefinitionGroup,
  SettingDefinitionItem,
  SettingGroupItem,
} from "obsidian";
import { z } from "zod";
import { conflictPolicySchema, joinIgnorePatterns, splitIgnorePatterns, syncModeKindSchema } from "@/domain/settings";
import type { KagamiSettings } from "@/domain/settings";
import { disableOfficialLiveSync, isOfficialLiveSyncEnabled } from "./coexistence";
import { attachPasswordToggle, confirmAction } from "./dialogs";
import { SETTING_GROUP_CLS, buildConnectionGroup, buildIgnoredFilesPage, buildMaintenancePage } from "./setting-pages";
import type { SettingBuilders, SettingTabActions } from "./setting-pages";

const numericLimits = {
  periodicReplicationInterval: { schema: z.number().int().min(5).max(5000), min: 5, max: 5000 },
  syncMaxSizeInMB: { schema: z.number().min(0), min: 0, max: undefined },
  syncGuardMinimumFiles: { schema: z.number().int().min(1), min: 1, max: undefined },
};

const directPatchSchema = z
  .object({
    couchDB_URI: z.string(),
    couchDB_USER: z.string(),
    couchDB_PASSWORD: z.string(),
    couchDB_DBNAME: z.string(),
    couchDB_CustomHeaders: z.string(),
    useRequestAPI: z.boolean(),
    encrypt: z.boolean(),
    passphrase: z.string(),
    usePathObfuscation: z.boolean(),
    syncMode: syncModeKindSchema,
    periodicReplicationInterval: numericLimits.periodicReplicationInterval.schema,
    keepReplicationActiveInBackground: z.boolean(),
    conflictPolicy: conflictPolicySchema,
    syncMaxSizeInMB: numericLimits.syncMaxSizeInMB.schema,
    useIgnoreFiles: z.boolean(),
    ignoreFiles: z.string(),
    syncGuardEnabled: z.boolean(),
    syncGuardMinimumFiles: numericLimits.syncGuardMinimumFiles.schema,
    showStatusOnStatusbar: z.boolean(),
    showVerboseLog: z.boolean(),
  })
  .partial();

type DirectSettingKey = keyof z.infer<typeof directPatchSchema>;

function isDirectSettingKey(key: string): key is DirectSettingKey {
  return key in directPatchSchema.shape;
}

function isStringValue(value: string | number | boolean | null | undefined): value is string {
  return typeof value === "string";
}

function formatNumberRangeError(min: number, max: number | undefined): string {
  const bound = max === undefined ? " or greater" : ` to ${max}`;
  return `Enter a number from ${min}${bound}.`;
}

export class KagamiSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: Plugin,
    private readonly actions: SettingTabActions,
  ) {
    super(app, plugin);
    this.containerEl.addClass("kagami-settings");
  }

  private get settings(): KagamiSettings {
    return this.actions.getSettings();
  }

  private async runAsync(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "The action could not be completed.");
    }
  }

  private run(fn: () => Promise<void>): void {
    void this.runAsync(fn);
  }

  private action(name: string, fn: () => Promise<void>, desc?: string): SettingGroupItem {
    const item: SettingGroupItem = {
      name,
      action: () => {
        this.run(fn);
      },
    };
    if (desc !== undefined) item.desc = desc;
    return item;
  }

  private toggle(name: string, key: string, visible?: () => boolean): SettingDefinitionControl {
    const item: SettingDefinitionControl = { name, control: { type: "toggle", key } };
    if (visible !== undefined) item.visible = visible;
    return item;
  }

  private text(name: string, key: string, multiline = false): SettingDefinitionControl {
    return { name, control: { type: multiline ? "textarea" : "text", key } };
  }

  private number(name: string, key: keyof typeof numericLimits, visible?: () => boolean): SettingDefinitionControl {
    const { schema, min, max } = numericLimits[key];
    const control: SettingDefinitionControl["control"] = {
      type: "number",
      key,
      min,
      validate: (value) => (schema.safeParse(value).success ? undefined : formatNumberRangeError(min, max)),
    };
    if (max !== undefined) control.max = max;
    const item: SettingDefinitionControl = { name, control };
    if (visible !== undefined) item.visible = visible;
    return item;
  }

  private mountPasswordInput(
    inputEl: HTMLInputElement,
    name: string,
    key: "couchDB_PASSWORD" | "passphrase",
    lifetime: Component,
  ): void {
    const toggleBtn = attachPasswordToggle(inputEl, name, lifetime);
    const commit = () => {
      if (inputEl.value !== this.settings[key]) {
        this.run(async () => {
          await this.setControlValue(key, inputEl.value);
        });
      }
    };
    lifetime.registerDomEvent(inputEl, "blur", (event) => {
      if (event.relatedTarget !== toggleBtn) commit();
    });
    lifetime.registerDomEvent(toggleBtn, "blur", (event) => {
      if (event.relatedTarget !== inputEl) commit();
    });
  }

  private password(name: string, key: "couchDB_PASSWORD" | "passphrase"): SettingGroupItem {
    return {
      name,
      render: (setting) => {
        const lifetime = this.plugin.addChild(new Component());
        setting.addText((text) => {
          text.inputEl.type = "password";
          text.inputEl.autocomplete = "current-password";
          text.setValue(this.settings[key]);
          this.mountPasswordInput(text.inputEl, name, key, lifetime);
        });
        return () => {
          this.plugin.removeChild(lifetime);
        };
      },
    };
  }

  override getControlValue(key: string): string | number | boolean | undefined {
    if (key.startsWith("ignore:")) {
      return splitIgnorePatterns(this.settings.syncIgnoreRegEx)[Number(key.slice(7))];
    }
    if (isDirectSettingKey(key)) return this.settings[key];
    return undefined;
  }

  private async updateIgnorePattern(indexStr: string, value: string): Promise<void> {
    const patterns = splitIgnorePatterns(this.settings.syncIgnoreRegEx);
    const index = Number(indexStr);
    if (!Number.isInteger(index) || index < 0 || index >= patterns.length) {
      throw new RangeError("Unknown ignored-file pattern.");
    }
    new RegExp(value, "u");
    patterns[index] = value;
    await this.actions.saveSettingsPatch({ syncIgnoreRegEx: joinIgnorePatterns(patterns) });
  }

  override async setControlValue(key: string, value: string | number | boolean | null | undefined): Promise<void> {
    if (key.startsWith("ignore:") && isStringValue(value)) {
      await this.updateIgnorePattern(key.slice(7), value);
      this.update();
      return;
    }
    if (!isDirectSettingKey(key)) throw new TypeError(`Unknown setting: ${key}`);
    const parsed = directPatchSchema.safeParse({ [key]: value });
    if (!parsed.success) throw new TypeError(`Invalid value for ${key}.`);
    if (key === "encrypt" && value === true && this.settings.passphrase.length === 0) {
      throw new Error("Enter an encryption passphrase before enabling encryption.");
    }
    const cleanPatch: Partial<KagamiSettings> = {};
    for (const [patchKey, patchVal] of Object.entries(parsed.data)) {
      if (patchVal !== undefined) Object.assign(cleanPatch, { [patchKey]: patchVal });
    }
    await this.actions.saveSettingsPatch(cleanPatch);
    this.update();
  }

  private createBuilders(): SettingBuilders {
    return {
      app: this.app,
      actions: this.actions,
      update: () => {
        this.update();
      },
      run: (fn) => {
        this.run(fn);
      },
      action: (name, fn, desc) => this.action(name, fn, desc),
      toggle: (name, key, visible) => this.toggle(name, key, visible),
      text: (name, key, multiline) => this.text(name, key, multiline),
      number: (name, key, visible) => this.number(name, key, visible),
      password: (name, key) => this.password(name, key),
    };
  }

  private buildCoexistenceGroup(): SettingDefinitionGroup {
    const actionTitle = "Disable Self-hosted LiveSync";
    return {
      type: "group",
      cls: SETTING_GROUP_CLS,
      heading: "Conflicting sync plugin active",
      items: [
        this.action(actionTitle, async () => {
          const ok = await confirmAction(
            this.app,
            actionTitle,
            "Running both Self-hosted LiveSync and Kagami on the same vault can cause conflicts. Disable it now?",
            actionTitle,
            true,
          );
          if (ok && (await disableOfficialLiveSync(this.app))) {
            new Notice("Self-hosted LiveSync has been disabled.");
            this.update();
          }
        }),
      ],
    };
  }

  private buildSyncGroup(): SettingDefinitionGroup {
    return {
      type: "group",
      cls: SETTING_GROUP_CLS,
      heading: "Sync",
      items: [
        {
          name: "Sync mode",
          control: {
            type: "dropdown",
            key: "syncMode",
            options: {
              live: "Live (real-time)",
              periodic: "Periodic",
              "on-events": "On file events",
              manual: "Manual only",
            },
          },
        },
        this.number(
          "Periodic interval (seconds)",
          "periodicReplicationInterval",
          () => this.settings.syncMode === "periodic",
        ),
        this.toggle(
          "Keep syncing in background",
          "keepReplicationActiveInBackground",
          () => !Platform.isMobile && (this.settings.syncMode === "live" || this.settings.syncMode === "periodic"),
        ),
        {
          name: "Conflict resolution",
          control: {
            type: "dropdown",
            key: "conflictPolicy",
            options: {
              "auto-merge": "Auto-merge Markdown, ask for others",
              newer: "Keep newer file automatically",
              ask: "Always ask before merging",
            },
          },
        },
      ],
    };
  }

  override getSettingDefinitions(): SettingDefinitionItem[] {
    const builders = this.createBuilders();
    const items: SettingDefinitionItem[] = [];
    if (isOfficialLiveSyncEnabled(this.app)) items.push(this.buildCoexistenceGroup());
    items.push(
      buildConnectionGroup(builders),
      this.buildSyncGroup(),
      { type: "group", cls: SETTING_GROUP_CLS, heading: "What to sync", items: [buildIgnoredFilesPage(builders)] },
      {
        type: "group",
        cls: SETTING_GROUP_CLS,
        heading: "Safety and maintenance",
        items: [
          this.toggle("Show sync status in status bar", "showStatusOnStatusbar"),
          this.toggle("Deletion protection (SyncGuard)", "syncGuardEnabled"),
          this.number(
            "Minimum files for deletion protection",
            "syncGuardMinimumFiles",
            () => this.settings.syncGuardEnabled,
          ),
          buildMaintenancePage(builders),
        ],
      },
    );
    return items;
  }
}
