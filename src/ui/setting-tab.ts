import { Component, Notice, Platform, PluginSettingTab } from "obsidian";
import type { SettingDefinitionControl, SettingDefinitionItem, SettingGroupItem } from "obsidian";
import { z } from "zod";
import { Settings } from "@/domain/settings";
import type KagamiPlugin from "@/main";
import { Coexistence } from "@/ui/coexistence";
import { Dialogs } from "@/ui/dialogs";
import { SettingPages } from "@/ui/setting-pages";

export * as SettingTab from "@/ui/setting-tab";

const IGNORE_KEY_PREFIX = "ignore:";

const EDITABLE = [
  "couchDB_URI",
  "couchDB_USER",
  "couchDB_PASSWORD",
  "couchDB_DBNAME",
  "couchDB_CustomHeaders",
  "useRequestAPI",
  "encrypt",
  "passphrase",
  "usePathObfuscation",
  "syncMode",
  "periodicReplicationInterval",
  "keepReplicationActiveInBackground",
  "conflictPolicy",
  "syncMaxSizeInMB",
  "useIgnoreFiles",
  "ignoreFiles",
  "syncGuardEnabled",
  "syncGuardMinimumFiles",
  "showStatusOnStatusbar",
  "showVerboseLog",
] as const;

type EditableKey = (typeof EDITABLE)[number];
export type NumberKey = "periodicReplicationInterval" | "syncMaxSizeInMB" | "syncGuardMinimumFiles";
export type SecretKey = "couchDB_PASSWORD" | "passphrase";

function isEditable(key: string): key is EditableKey {
  return EDITABLE.some((editable) => editable === key);
}

export class Tab extends PluginSettingTab {
  constructor(readonly plugin: KagamiPlugin) {
    super(plugin.app, plugin);
    this.containerEl.addClass("kagami-settings");
  }

  get settings(): Settings.Info {
    return this.plugin.config;
  }

  run(fn: () => Promise<void>): void {
    void this.runReported(fn);
  }

  action(name: string, fn: () => Promise<void>, desc = ""): SettingGroupItem {
    const item: SettingGroupItem = {
      name,
      action: () => {
        this.run(fn);
      },
    };
    if (desc.length > 0) item.desc = desc;
    return item;
  }

  toggle(name: string, key: EditableKey, visible = () => true): SettingDefinitionControl {
    return { name, visible, control: { type: "toggle", key } };
  }

  text(name: string, key: EditableKey, multiline = false): SettingDefinitionControl {
    return { name, control: { type: multiline ? "textarea" : "text", key } };
  }

  number(name: string, key: NumberKey, visible = () => true): SettingDefinitionControl {
    const schema = Settings.Info.shape[key].unwrap();
    const min = schema.minValue ?? 0;
    const max = schema.maxValue;
    const range = max === null || !Number.isFinite(max) ? `${min} or greater` : `${min} to ${max}`;
    const control: SettingDefinitionControl["control"] = {
      type: "number",
      key,
      min,
      validate: (value) => (schema.safeParse(value).success ? undefined : `Enter a number from ${range}.`),
    };
    if (max !== null && Number.isFinite(max)) control.max = max;
    return { name, visible, control };
  }

  password(name: string, key: SecretKey): SettingGroupItem {
    return {
      name,
      render: (setting) => {
        const lifetime = this.plugin.addChild(new Component());
        setting.addText((text) => {
          text.inputEl.type = "password";
          text.inputEl.autocomplete = "current-password";
          text.setValue(this.settings[key]);
          this.commitOnBlur(text.inputEl, name, key, lifetime);
        });
        return () => {
          this.plugin.removeChild(lifetime);
        };
      },
    };
  }

  override getControlValue(key: string): string | number | boolean | undefined {
    if (key.startsWith(IGNORE_KEY_PREFIX)) {
      return Settings.ignorePatterns(this.settings)[Number(key.slice(IGNORE_KEY_PREFIX.length))];
    }
    return isEditable(key) ? this.settings[key] : undefined;
  }

  override async setControlValue(key: string, value: string | number | boolean | null | undefined): Promise<void> {
    await this.plugin.updateSettings(this.applyControlValue(key, value));
    this.update();
  }

  override getSettingDefinitions(): SettingDefinitionItem[] {
    const items: SettingDefinitionItem[] = [];
    if (Coexistence.isLiveSyncEnabled(this.app)) items.push(this.coexistenceGroup());
    items.push(
      SettingPages.connection(this),
      this.syncGroup(),
      { type: "group", cls: SettingPages.GROUP_CLS, heading: "What to sync", items: [SettingPages.ignoredFiles(this)] },
      {
        type: "group",
        cls: SettingPages.GROUP_CLS,
        heading: "Safety and maintenance",
        items: [
          this.toggle("Show sync status in status bar", "showStatusOnStatusbar"),
          this.toggle("Deletion protection (SyncGuard)", "syncGuardEnabled"),
          this.number(
            "Minimum files for deletion protection",
            "syncGuardMinimumFiles",
            () => this.settings.syncGuardEnabled,
          ),
          SettingPages.maintenance(this),
        ],
      },
    );
    return items;
  }

  private async runReported(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "The action could not be completed.");
    }
  }

  private applyControlValue(key: string, value: string | number | boolean | null | undefined): Settings.Info {
    const pattern = z.string().safeParse(value);
    if (key.startsWith(IGNORE_KEY_PREFIX) && pattern.success) {
      return this.withIgnorePattern(Number(key.slice(IGNORE_KEY_PREFIX.length)), pattern.data);
    }
    if (!isEditable(key)) throw new TypeError(`Unknown setting: ${key}`);
    if (!Settings.Info.shape[key].unwrap().safeParse(value).success) throw new TypeError(`Invalid value for ${key}.`);
    if (key === "encrypt" && value === true && this.settings.passphrase.length === 0) {
      throw new Error("Enter an encryption passphrase before enabling encryption.");
    }
    return Settings.Info.parse({ ...this.settings, [key]: value });
  }

  private withIgnorePattern(index: number, pattern: string): Settings.Info {
    const patterns = Settings.ignorePatterns(this.settings);
    if (!Number.isInteger(index) || index < 0 || index >= patterns.length) {
      throw new RangeError("Unknown ignored-file pattern.");
    }
    new RegExp(pattern, "u");
    patterns[index] = pattern;
    return { ...this.settings, syncIgnoreRegEx: Settings.joinIgnorePatterns(patterns) };
  }

  private commitOnBlur(inputEl: HTMLInputElement, name: string, key: SecretKey, lifetime: Component): void {
    const toggleBtn = Dialogs.passwordToggle(inputEl, name, lifetime);
    const commit = (event: FocusEvent, partner: HTMLElement) => {
      if (event.relatedTarget === partner || inputEl.value === this.settings[key]) return;
      this.run(async () => {
        await this.setControlValue(key, inputEl.value);
      });
    };
    lifetime.registerDomEvent(inputEl, "blur", (event) => {
      commit(event, toggleBtn);
    });
    lifetime.registerDomEvent(toggleBtn, "blur", (event) => {
      commit(event, inputEl);
    });
  }

  private coexistenceGroup(): SettingDefinitionItem {
    const title = "Disable Self-hosted LiveSync";
    return {
      type: "group",
      cls: SettingPages.GROUP_CLS,
      heading: "Conflicting sync plugin active",
      items: [
        this.action(title, async () => {
          const ok = await Dialogs.confirm(this.app, {
            title,
            message:
              "Running both Self-hosted LiveSync and Kagami on the same vault can cause conflicts. Disable it now?",
            action: title,
            destructive: true,
          });
          if (ok && (await Coexistence.disableLiveSync(this.app))) {
            new Notice("Self-hosted LiveSync has been disabled.");
            this.update();
          }
        }),
      ],
    };
  }

  private syncGroup(): SettingDefinitionItem {
    return {
      type: "group",
      cls: SettingPages.GROUP_CLS,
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
}
