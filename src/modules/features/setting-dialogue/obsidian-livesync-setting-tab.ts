import type { App } from "@/deps";
import { z } from "zod";
import { Component, Modal, Notice, Platform, PluginSettingTab, setIcon } from "@/deps";
import type {
  SettingDefinitionControl,
  SettingDefinitionGroup,
  SettingDefinitionItem,
  SettingDefinitionList,
  SettingDefinitionPage,
  SettingGroupItem,
} from "obsidian";
import type ObsidianLiveSyncPlugin from "@/main";
import { REMOTE_COUCHDB } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { CustomRegExpSource, ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { constructCustomRegExpList, splitCustomRegExpList } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { formatIdRecoveryCode } from "@vrtmrz/livesync-commonlib/settings";
import { REMOTE_RESOURCE_KINDS } from "@vrtmrz/livesync-commonlib/replication";
import {
  EVENT_REQUEST_COPY_SETUP_URI,
  EVENT_REQUEST_SHOW_SETUP_QR,
  EVENT_REQUEST_RELOAD_SETTING_TAB,
  EVENT_INSPECT_DB_INTEGRITY,
  EVENT_REQUEST_PERFORM_GC_V3,
  EVENT_ON_UNRESOLVED_ERROR,
  eventHub,
} from "@/common/events";
import {
  discoverInstalledPlugins,
  readVaultPluginSyncState,
  buildVaultPluginSyncPatch,
  formatVaultPluginSyncSummary,
} from "@/features/vault-plugin-sync/vault-plugin-sync";
import { getSyncGuardSettings, setSyncGuardSetting } from "@/modules/services/obsidian-setting-service";
import type { ObsidianSettingService } from "@/modules/services/obsidian-setting-service";
import type { ObsidianServiceContext } from "@/modules/services/obsidian-service-context";
import { OPEN_JOINED_DEVICES } from "@/service-features/joined-devices/command";
import { discardSettingsAndLocalDatabase } from "@/service-features/setup-obsidian/settings-reset";
import { closeObsidianSettings } from "@/modules/core-obsidian/ui/obsidian-settings";
import { attachPasswordToggle } from "@/modules/core-obsidian/ui/dialogs";
import { VIEW_TYPE_LOG } from "@/modules/features/log/log-pane-view";
import { withOwnedRemoteResource } from "@/common/core/replication/owned-remote-resource";
import { SetupManager, UserMode } from "@/modules/features/setup-manager";
import { confirmAction } from "@/modules/features/setup-wizard/modals/initialisation-confirm-modal";
import { fixServerSettings } from "@/modules/features/setup-wizard/modals/setup-modal";
import { checkConfig } from "@/modules/features/setup-wizard/connection/couch-db-checks";
import { updateSingleCouchDBConnection } from "@/modules/features/setup-wizard/manual-remote-settings";
import {
  disableOfficialLiveSync,
  isOfficialLiveSyncEnabled,
} from "@/service-features/setup-obsidian/legacy-plugin-coexistence";

const numericSettingEdits = {
  periodicReplicationInterval: {
    schema: z.number().min(5).max(5000),
    min: 5,
    max: 5000,
    message: "The interval must be from 5 to 5000 seconds.",
  },
  syncMaxSizeInMB: {
    schema: z.number().min(0),
    min: 0,
    max: undefined,
    message: "The size must be 0 or greater.",
  },
  syncGuardMinimumFiles: {
    schema: z.int().min(1),
    min: 1,
    max: undefined,
    message: "SyncGuard minimum files must be a positive integer",
  },
};
const editableSettingsPatchSchema = z
  .object({
    couchDB_URI: z.string(),
    couchDB_USER: z.string(),
    couchDB_DBNAME: z.string(),
    useRequestAPI: z.boolean(),
    couchDB_CustomHeaders: z.string(),
    encrypt: z.boolean(),
    usePathObfuscation: z.boolean(),
    periodicReplicationInterval: numericSettingEdits.periodicReplicationInterval.schema,
    syncMaxSizeInMB: numericSettingEdits.syncMaxSizeInMB.schema,
    useIgnoreFiles: z.boolean(),
    ignoreFiles: z.string(),
    showStatusOnStatusbar: z.boolean(),
    showStatusOnEditor: z.boolean(),
    keepReplicationActiveInBackground: z.boolean(),
  })
  .partial();
const editableSettingKeySchema = editableSettingsPatchSchema.keyof();
const uiSettingEditSchema = z
  .discriminatedUnion("key", [
    z.object({ key: z.literal("syncMode"), value: z.enum(["LIVESYNC", "PERIODIC", "ONEVENTS"]) }),
    z.object({ key: z.literal("syncOnEvents"), value: z.boolean() }),
    z.object({ key: z.literal("conflictResolution"), value: z.enum(["auto-merge", "newer", "ask"]) }),
    z.object({ key: z.literal("verboseLogging"), value: z.boolean() }),
  ])
  .transform((edit): Partial<ObsidianLiveSyncSettings> => {
    switch (edit.key) {
      case "syncMode":
        return { liveSync: edit.value === "LIVESYNC", periodicReplication: edit.value === "PERIODIC" };
      case "syncOnEvents":
        return { syncOnStart: edit.value, syncOnSave: edit.value, syncOnFileOpen: edit.value };
      case "conflictResolution":
        return { resolveConflictsByNewerFile: edit.value === "newer", disableMarkdownAutoMerge: edit.value === "ask" };
      case "verboseLogging":
        return { showVerboseLog: edit.value, lessInformationInLog: !edit.value };
    }
  });
const reconstructionKeys = new Set(["encrypt", "usePathObfuscation", "passphrase"]);

export class ObsidianLiveSyncSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    readonly plugin: ObsidianLiveSyncPlugin,
  ) {
    super(app, plugin);
    this.containerEl?.addClass("kagami-settings");
    const refresh = () => this.update();
    eventHub.onEvent(EVENT_REQUEST_RELOAD_SETTING_TAB, refresh);
    plugin.register(() => eventHub.off(EVENT_REQUEST_RELOAD_SETTING_TAB, refresh));
  }

  get core() {
    return this.plugin.core;
  }
  loadSettings(): Promise<void> {
    this.update();
    return Promise.resolve();
  }
  get services() {
    return this.core.services;
  }
  private get settings() {
    return this.core.settings;
  }
  private get settingService() {
    return this.services.setting as ObsidianSettingService<ObsidianServiceContext>;
  }
  private get setup() {
    return this.core.getModule(SetupManager);
  }
  private get syncMode(): string {
    return this.settings.liveSync ? "LIVESYNC" : this.settings.periodicReplication ? "PERIODIC" : "ONEVENTS";
  }

  private run(action: () => void | Promise<unknown>): void {
    void Promise.resolve()
      .then(action)
      .catch((error: unknown) => {
        new Notice(error instanceof Error ? error.message : "The action could not be completed.");
      });
  }

  private action(name: string, action: () => void | Promise<unknown>, desc?: string): SettingGroupItem {
    return { name, desc, action: () => this.run(action) };
  }

  private toggle(name: string, key: string, visible?: () => boolean): SettingDefinitionControl {
    return { name, visible, control: { type: "toggle", key } };
  }

  private text(name: string, key: string, multiline = false): SettingDefinitionControl {
    return { name, control: { type: multiline ? "textarea" : "text", key } };
  }

  private number(
    name: string,
    key: keyof typeof numericSettingEdits,
    visible?: () => boolean,
  ): SettingDefinitionControl {
    const { schema, min, max } = numericSettingEdits[key];
    return {
      name,
      visible,
      control: {
        type: "number",
        key,
        min,
        max,
        validate: (value) =>
          schema.safeParse(value).success
            ? undefined
            : `Enter a number from ${min}${max === undefined ? " or greater" : ` to ${max}`}.`,
      },
    };
  }

  private password(name: string, key: "couchDB_PASSWORD" | "passphrase"): SettingGroupItem {
    // A secret control stores a reference rather than a password. Keep the shared
    // settings contract plaintext in memory, with SecretStorage owned by the host service.
    return {
      name,
      render: (setting) => {
        const lifetime = this.plugin.addChild(new Component());
        setting.addText((text) => {
          text.inputEl.type = "password";
          text.inputEl.autocomplete = "current-password";
          text.setValue(
            key === "passphrase" ? this.settingService.getE2EEPassphrase() : this.settingService.getCouchDBPassword(),
          );
          const toggleBtn = attachPasswordToggle(text.inputEl, name, lifetime);
          const commitIfChanged = () => {
            if (text.getValue() !== this.getControlValue(key))
              this.run(() => this.setControlValue(key, text.getValue()));
          };
          lifetime.registerDomEvent(text.inputEl, "blur", (event) => {
            if (event.relatedTarget === toggleBtn) return;
            commitIfChanged();
          });
          lifetime.registerDomEvent(toggleBtn, "blur", (event) => {
            if (event.relatedTarget === text.inputEl) return;
            commitIfChanged();
          });
        });
        return () => {
          this.plugin.removeChild(lifetime);
        };
      },
    };
  }

  override getControlValue(key: string): unknown {
    if (key === "syncMode") return this.syncMode;
    if (key === "syncOnEvents")
      return this.settings.syncOnStart && this.settings.syncOnSave && this.settings.syncOnFileOpen;
    if (key === "conflictResolution")
      return this.settings.resolveConflictsByNewerFile
        ? "newer"
        : this.settings.disableMarkdownAutoMerge
          ? "ask"
          : "auto-merge";
    if (key === "verboseLogging") return this.settings.showVerboseLog;
    if (key === "syncGuardEnabled" || key === "syncGuardMinimumFiles")
      return getSyncGuardSettings(this.services.setting)[key];
    const state = readVaultPluginSyncState(this.settings, this.app.vault.configDir);
    if (key === "obsidianSettings") return state.syncObsidianSettings;
    if (key.startsWith("plugin:")) return state.syncedPluginIds.includes(key.slice(7));
    if (key.startsWith("ignore:")) return this.ignorePatterns()[Number(key.slice(7))];
    return Reflect.get(this.settings, key);
  }

  override async setControlValue(key: string, value: unknown): Promise<void> {
    if (key === "syncGuardEnabled" && typeof value === "boolean") {
      await setSyncGuardSetting(this.services.setting, key, value);
    } else if (key === "syncGuardMinimumFiles" && typeof value === "number") {
      await setSyncGuardSetting(this.services.setting, key, value);
    } else if (key === "obsidianSettings" || key.startsWith("plugin:")) {
      if (typeof value !== "boolean") throw new TypeError("Expected a toggle value");
      const state = readVaultPluginSyncState(this.settings, this.app.vault.configDir);
      if (key === "obsidianSettings") state.syncObsidianSettings = value;
      else {
        const id = key.slice(7);
        if (!discoverInstalledPlugins(this.app).some((plugin) => plugin.id === id))
          throw new Error("The plug-in is no longer installed.");
        state.syncedPluginIds = state.syncedPluginIds.filter((existing) => existing !== id);
        if (value) state.syncedPluginIds.push(id);
      }
      await this.savePatch(
        buildVaultPluginSyncPatch(state, this.app.vault.configDir, this.settings.syncInternalFilesIgnorePatterns),
      );
    } else if (key.startsWith("ignore:") && typeof value === "string") {
      const patterns = this.ignorePatterns();
      const index = Number(key.slice(7));
      if (!Number.isInteger(index) || index < 0 || index >= patterns.length)
        throw new RangeError("Unknown ignored-file pattern");
      new RegExp(value);
      patterns[index] = value as CustomRegExpSource;
      await this.saveIgnorePatterns(patterns);
    } else {
      let patch: Partial<ObsidianLiveSyncSettings>;
      const uiEdit = uiSettingEditSchema.safeParse({ key, value });
      if (uiEdit.success) {
        patch = uiEdit.data;
      } else if ((key === "couchDB_PASSWORD" || key === "passphrase") && typeof value === "string") {
        patch = key === "passphrase" ? { passphrase: value } : { couchDB_PASSWORD: value };
      } else {
        const parsedKey = editableSettingKeySchema.safeParse(key);
        if (!parsedKey.success) throw new TypeError(`Invalid setting value: ${key}`);
        const parsedPatch = editableSettingsPatchSchema.safeParse({ [parsedKey.data]: value });
        if (!parsedPatch.success) {
          if (typeof value === "number" && key === "periodicReplicationInterval")
            throw new RangeError(numericSettingEdits.periodicReplicationInterval.message);
          if (typeof value === "number" && key === "syncMaxSizeInMB")
            throw new RangeError(numericSettingEdits.syncMaxSizeInMB.message);
          throw new TypeError(`Invalid setting value: ${key}`);
        }
        patch = parsedPatch.data;
      }
      if (key === "usePathObfuscation" && typeof value === "boolean") patch.encryptInternalMetadata = value;
      if (key === "encrypt" && value === true && !this.settingService.getE2EEPassphrase()) {
        throw new Error("Enter an encryption passphrase before enabling encryption.");
      }
      if (
        this.settings.isConfigured &&
        reconstructionKeys.has(key) &&
        (key !== "passphrase" || this.settings.encrypt)
      ) {
        await this.setup.applySettingsWithInitialisationChoice({ applySettings: () => this.savePatch(patch) });
      } else await this.savePatch(patch);
      if (key === "syncMode" || key === "syncOnEvents") await this.services.control.applySettings();
      if (key === "showStatusOnEditor") eventHub.emitEvent(EVENT_ON_UNRESOLVED_ERROR);
    }
    this.update();
  }

  private async savePatch(patch: Partial<ObsidianLiveSyncSettings>): Promise<void> {
    if (Object.keys(patch).some((key) => key.startsWith("couchDB_") || key === "useRequestAPI")) {
      const draft = { ...this.settings, ...patch, remoteConfigurations: { ...this.settings.remoteConfigurations } };
      patch = { ...patch, ...updateSingleCouchDBConnection(draft) };
      patch.remoteConfigurations = { ...this.settings.remoteConfigurations, ...patch.remoteConfigurations };
    }
    const previous = Object.fromEntries(Object.keys(patch).map((key) => [key, Reflect.get(this.settings, key)]));
    Object.assign(this.settings, patch);
    try {
      await this.services.setting.saveSettingData();
    } catch (error) {
      Object.assign(this.settings, previous);
      throw error;
    }
    if (patch.couchDB_PASSWORD !== undefined) this.settingService.setCouchDBPassword(patch.couchDB_PASSWORD);
    if (patch.passphrase !== undefined) this.settingService.setE2EEPassphrase(patch.passphrase);
  }

  private ignorePatterns(): CustomRegExpSource[] {
    return splitCustomRegExpList(this.settings.syncIgnoreRegEx, "|[]|");
  }
  private async saveIgnorePatterns(patterns: CustomRegExpSource[]): Promise<void> {
    await this.savePatch({ syncIgnoreRegEx: constructCustomRegExpList(patterns, "|[]|") });
    this.update();
  }

  private vaultPluginPage(): SettingDefinitionPage {
    return {
      type: "page",
      name: "Vault and plugin sync",
      displayValue: () =>
        formatVaultPluginSyncSummary(readVaultPluginSyncState(this.settings, this.app.vault.configDir)),
      items: [
        {
          type: "group",
          cls: "kagami-setting-group",
          heading: "Obsidian configuration",
          items: [
            {
              ...this.toggle("Obsidian settings", "obsidianSettings"),
              desc: "Sync core settings, hotkeys, appearance, themes, and snippets. Workspace layout and this plug-in's configuration are excluded.",
            },
          ],
        },
        {
          type: "group",
          cls: "kagami-setting-group",
          heading: "Community plugins",
          items: discoverInstalledPlugins(this.app).map((plugin) => ({
            ...this.toggle(plugin.name, `plugin:${plugin.id}`),
            desc: `${plugin.version ?? "Unknown version"} · ${plugin.enabled ? "Enabled" : "Disabled"}`,
          })),
        },
      ],
    };
  }

  private ignoredFilesPage(): SettingDefinitionPage {
    const list: SettingDefinitionList = {
      type: "list",
      cls: "kagami-setting-group",
      heading: "Ignored files",
      emptyState: "No ignored-file patterns.",
      items: this.ignorePatterns().map((_pattern, index) => ({
        name: `Pattern ${index + 1}`,
        control: {
          type: "text",
          key: `ignore:${index}`,
          validate: (value) => {
            try {
              new RegExp(value);
            } catch {
              return "Enter a valid regular expression.";
            }
          },
        },
      })),
      addItem: {
        name: "Add pattern",
        action: () =>
          this.run(async () => {
            const pattern = await this.services.UI.confirm.askString("Ignore files", "Regular expression", "");
            if (pattern === false || !pattern) return;
            new RegExp(pattern);
            await this.saveIgnorePatterns([...this.ignorePatterns(), pattern as CustomRegExpSource]);
          }),
      },
      onDelete: (index) =>
        this.run(async () => {
          const patterns = this.ignorePatterns();
          patterns.splice(index, 1);
          await this.saveIgnorePatterns(patterns);
        }),
    };
    return {
      type: "page",
      name: "Ignored files and size limit",
      items: [
        list,
        {
          type: "group",
          cls: "kagami-setting-group",
          items: [
            this.number("Max file size (MB)", "syncMaxSizeInMB"),
            this.toggle("Use ignore files", "useIgnoreFiles"),
            { ...this.text("Ignore file names", "ignoreFiles", true), visible: () => this.settings.useIgnoreFiles },
          ],
        },
      ],
    };
  }

  private connectionGroup(): SettingDefinitionGroup {
    if (!this.settings.isConfigured)
      return {
        type: "group",
        cls: "kagami-setting-group",
        heading: "Set up sync",
        items: [
          this.action("Set up CouchDB sync", () => this.setup.startOnBoarding()),
          this.action("Connect with setup URI", () => this.setup.onUseSetupURI(UserMode.ExistingUser)),
        ],
      };
    return {
      type: "group",
      cls: "kagami-setting-group",
      heading: "Connection",
      items: [
        {
          type: "page",
          name: "CouchDB server",
          displayValue: () => `${this.settings.couchDB_URI} / ${this.settings.couchDB_DBNAME}`,
          status: () => (!this.settings.isConfigured || this.core.replicator?.remoteLocked ? "warning" : null),
          items: [
            {
              type: "group",
              cls: "kagami-setting-group",
              items: [
                this.text("Server URL", "couchDB_URI"),
                this.text("Username", "couchDB_USER"),
                this.password("Password", "couchDB_PASSWORD"),
                this.text("Database name", "couchDB_DBNAME"),
                this.toggle("Use Obsidian request API", "useRequestAPI"),
                this.text("Custom headers", "couchDB_CustomHeaders", true),
                this.action("Test connection", () => this.testConnection()),
                this.action("Check and fix server settings", async () => {
                  const results = await checkConfig({ ...this.settings });
                  if (await fixServerSettings(this.app, results)) {
                    const checked = await checkConfig({ ...this.settings });
                    new Notice(
                      checked
                        .filter((result) => "result" in result && result.result === "error")
                        .map((result) => result.message)
                        .join("\n") || "Server settings verified.",
                    );
                  } else new Notice(results.map((result) => result.message).join("\n"));
                }),
              ],
            },
          ],
        },
        {
          type: "page",
          name: "End-to-end encryption",
          displayValue: () => (this.settings.encrypt ? "Enabled" : "Off"),
          status: () => (this.settings.encrypt ? null : "warning"),
          items: [
            {
              type: "group",
              cls: "kagami-setting-group",
              items: [
                this.toggle("Encrypt notes", "encrypt"),
                this.password("Passphrase", "passphrase"),
                this.toggle("Encrypt file names and metadata", "usePathObfuscation"),
                {
                  ...this.action("View ID recovery code", () => {
                    const code = formatIdRecoveryCode(this.settings.idDerivationKey);
                    const modal = new Modal(this.app);
                    let resetTimer: number | undefined;
                    const originalClose = modal.onClose.bind(modal);
                    modal.onClose = () => {
                      if (resetTimer !== undefined) {
                        window.clearTimeout(resetTimer);
                        resetTimer = undefined;
                      }
                      originalClose();
                    };
                    modal.setTitle("ID recovery code");
                    modal.contentEl.createEl("p", {
                      cls: "setting-item-description",
                      text: "Keep this code secret. Store it somewhere safe before replacing every device.",
                    });
                    const boxWrap = modal.contentEl.createDiv({ cls: "kagami-code-box-wrap" });
                    const textarea = boxWrap.createEl("textarea", {
                      cls: "kagami-code-box kagami-code-box--with-action",
                      attr: { readonly: "", rows: "3", "aria-label": "ID recovery code", spellcheck: "false" },
                      text: code,
                    });
                    textarea.setCssStyles({ resize: "none" });
                    const copyBtn = boxWrap.createEl("button", {
                      cls: "clickable-icon kagami-code-copy-btn",
                      attr: { type: "button", "aria-label": "Copy ID recovery code" },
                    });
                    setIcon(copyBtn, "copy");
                    const status = modal.contentEl.createEl("p", {
                      cls: "kagami-status-note",
                      attr: { role: "status", "aria-live": "polite" },
                    });
                    copyBtn.addEventListener("click", () => {
                      void navigator.clipboard.writeText(code).then(
                        () => {
                          setIcon(copyBtn, "check");
                          copyBtn.addClass("is-copied");
                          status.setText("Copied to clipboard.");
                          if (resetTimer !== undefined) window.clearTimeout(resetTimer);
                          resetTimer = window.setTimeout(() => {
                            resetTimer = undefined;
                            setIcon(copyBtn, "copy");
                            copyBtn.removeClass("is-copied");
                          }, 1500);
                        },
                        (cause: unknown) => {
                          new Notice(`Could not copy to the clipboard: ${String(cause)}`);
                        },
                      );
                    });
                    const actions = modal.contentEl.createDiv({ cls: "modal-button-container" });
                    actions
                      .createEl("button", { cls: "mod-cta", text: "Close", attr: { type: "button" } })
                      .addEventListener("click", () => modal.close());
                    modal.open();
                  }),
                  visible: () => Boolean(this.settings.idDerivationKey),
                },
              ],
            },
          ],
        },
        {
          name: "Add another device",
          render: (setting) => {
            setting.addButton((button) => {
              button.setButtonText("Copy setup URI").onClick(() => {
                eventHub.emitEvent(EVENT_REQUEST_COPY_SETUP_URI);
              });
            });
            setting.addButton((button) => {
              button.setButtonText("Show QR code").onClick(() => {
                eventHub.emitEvent(EVENT_REQUEST_SHOW_SETUP_QR);
              });
            });
          },
        },
        this.action("Import setup URI", () => this.setup.onUseSetupURI(UserMode.ExistingUser)),
        this.action("Joined devices", () => this.services.UI.commands.invoke(OPEN_JOINED_DEVICES, undefined)),
      ],
    };
  }

  private confirm(
    name: string,
    message: string,
    action: () => void | Promise<unknown>,
    destructive = false,
  ): SettingGroupItem {
    return this.action(name, async () => {
      if (await confirmAction(this.app, name, message, name, destructive)) await action();
    });
  }

  private maintenancePage(): SettingDefinitionPage {
    return {
      type: "page",
      name: "Maintenance and troubleshooting",
      items: [
        {
          ...this.confirm(
            "Mark this device as resolved",
            "Back up this vault and verify that its files and local database match the intended server state before marking it resolved.",
            () => this.services.replication.markResolved(),
          ),
          visible: () => Boolean(this.core.replicator?.remoteLockedAndDeviceNotAccepted),
        },
        {
          ...this.confirm(
            "Unlock server",
            "Only unlock after every device has been checked and marked as resolved.",
            () => this.services.replication.markUnlocked(),
          ),
          visible: () => Boolean(this.core.replicator?.remoteLocked),
        },
        {
          type: "group",
          cls: "kagami-setting-group",
          heading: "Sync recovery",
          items: [
            this.confirm(
              "Download everything from server",
              "Back up unsynchronised vault files. The local database will be reconstructed from the server after restart.",
              () => this.core.rebuilder.scheduleFetch(),
            ),
            this.confirm(
              "Overwrite server with this vault",
              "This vault becomes authoritative. Server data and changes only on other devices can be lost. Back up every device and the server first.",
              () => this.core.rebuilder.scheduleRebuild(),
              true,
            ),
            this.confirm(
              "Lock server",
              "Stop other devices from synchronising until the server is explicitly unlocked.",
              () => this.services.replication.markLocked(),
            ),
          ],
        },
        {
          type: "group",
          cls: "kagami-setting-group",
          heading: "Storage",
          items: [
            this.action(
              "Reclaim server space",
              () => {
                this.closeSetting();
                eventHub.emitEvent(EVENT_REQUEST_PERFORM_GC_V3);
              },
              "Remove unreachable chunks and compact the remote database.",
            ),
            this.confirm(
              "Reset settings and local database",
              "Keep vault files and the remote database, discard this device's settings and local database, and restart Obsidian.",
              () =>
                discardSettingsAndLocalDatabase({
                  services: {
                    appLifecycle: this.services.appLifecycle,
                    database: this.services.database,
                    setting: this.services.setting,
                    UI: this.services.UI,
                  },
                  serviceModules: {},
                }),
              true,
            ),
          ],
        },
        {
          type: "group",
          cls: "kagami-setting-group",
          heading: "Diagnostics",
          items: [
            this.action("Inspect database integrity", () => {
              eventHub.emitEvent(EVENT_INSPECT_DB_INTEGRITY);
            }),
            this.action("Show log", () => {
              this.closeSetting();
              void this.services.API.showWindow(VIEW_TYPE_LOG);
            }),
            this.action("Copy diagnostic report", () =>
              this.app.commands.executeCommandById(`${this.plugin.manifest.id}:dump-debug-info`),
            ),
            this.toggle("Verbose logging", "verboseLogging"),
          ],
        },
      ],
    };
  }

  private legacyCoexistenceGroup(): SettingDefinitionGroup {
    return {
      type: "group",
      cls: "kagami-setting-group",
      heading: "Conflicting sync plugin active",
      visible: () => isOfficialLiveSyncEnabled(this.app),
      items: [
        this.action(
          "Disable Self-hosted LiveSync",
          async () => {
            if (
              !(await confirmAction(
                this.app,
                "Disable Self-hosted LiveSync",
                "Running both Self-hosted LiveSync and Kagami on the same vault can cause duplicate sync work or conflicts. Disable Self-hosted LiveSync now?",
                "Disable Self-hosted LiveSync",
                true,
              ))
            ) {
              return;
            }
            if (await disableOfficialLiveSync(this.app)) {
              new Notice("Self-hosted LiveSync has been disabled.");
              this.update();
            }
          },
          "Self-hosted LiveSync is still enabled in this vault. Disable it to avoid sync conflicts.",
        ),
      ],
    };
  }

  override getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      ...(isOfficialLiveSyncEnabled(this.app) ? [this.legacyCoexistenceGroup()] : []),
      this.connectionGroup(),
      {
        type: "group",
        cls: "kagami-setting-group",
        heading: "Sync",
        items: [
          {
            name: "Sync mode",
            control: {
              type: "dropdown",
              key: "syncMode",
              options: {
                LIVESYNC: "Live (real-time)",
                PERIODIC: "Periodic",
                ONEVENTS: "Manual / on events",
              },
            },
          },
          this.number("Periodic interval (seconds)", "periodicReplicationInterval", () => this.syncMode === "PERIODIC"),
          this.toggle("Sync on startup and save", "syncOnEvents", () => this.syncMode === "ONEVENTS"),
          this.toggle(
            "Keep syncing in background",
            "keepReplicationActiveInBackground",
            () => !Platform.isMobile && this.syncMode !== "ONEVENTS",
          ),
          {
            name: "Conflict resolution",
            control: {
              type: "dropdown",
              key: "conflictResolution",
              options: {
                "auto-merge": "Auto-merge Markdown, ask for others",
                newer: "Keep newer file automatically",
                ask: "Always ask before merging",
              },
            },
          },
        ],
      },
      {
        type: "group",
        cls: "kagami-setting-group",
        heading: "What to sync",
        items: [this.vaultPluginPage(), this.ignoredFilesPage()],
      },
      {
        type: "group",
        cls: "kagami-setting-group",
        heading: "Safety and maintenance",
        items: [
          this.toggle("Show sync status in status bar", "showStatusOnStatusbar"),
          this.toggle("Show sync status in editor", "showStatusOnEditor"),
          this.toggle("Deletion protection (SyncGuard)", "syncGuardEnabled"),
          this.number(
            "Minimum files for deletion protection",
            "syncGuardMinimumFiles",
            () => getSyncGuardSettings(this.services.setting).syncGuardEnabled,
          ),
          this.maintenancePage(),
        ],
      },
    ];
  }

  async testConnection(): Promise<void> {
    const probe = await this.services.replicator.createRemoteResource(REMOTE_RESOURCE_KINDS.CONNECTION, {
      ...this.settings,
      remoteType: REMOTE_COUCHDB,
    });
    if (!probe) throw new Error("CouchDB connection testing is unavailable.");
    await withOwnedRemoteResource(probe, async (owned) => {
      await owned.check({ createIfMissing: false, showResult: true });
    });
  }

  closeSetting(): void {
    closeObsidianSettings(this.app);
  }
}
