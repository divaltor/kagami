import type { App } from "@/deps.ts";
import { Modal, SettingGroup } from "@/deps.ts";
import type ObsidianLiveSyncPlugin from "@/main.ts";
import {
  buildVaultPluginSyncPatch,
  discoverInstalledPlugins,
  readVaultPluginSyncState,
} from "@/features/vault-plugin-sync/vault-plugin-sync.ts";

/**
 * Native Obsidian modal for selecting which Obsidian settings and community plugins
 * should sync automatically (plugin code, data.json, and hidden plugin files).
 */
export class PluginDialogModal extends Modal {
  private readonly plugin: ObsidianLiveSyncPlugin;
  private opened = false;

  constructor(app: App, plugin: ObsidianLiveSyncPlugin) {
    super(app);
    this.plugin = plugin;
  }

  isOpened(): boolean {
    return this.opened;
  }

  override onOpen(): void {
    this.opened = true;
    this.setTitle("Vault and plugin sync");
    this.render();
  }

  override onClose(): void {
    this.opened = false;
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("kagami-settings");

    const configDir = this.app.vault.configDir;
    const settings = this.plugin.core.settings;
    let state = readVaultPluginSyncState(settings, configDir);

    const persist = async () => {
      const patch = buildVaultPluginSyncPatch(state, configDir, settings.syncInternalFilesIgnorePatterns);
      await this.plugin.core.services.setting.applyPartial(patch, true);
    };

    new SettingGroup(contentEl).setHeading("Obsidian configuration").addSetting((setting) => {
      setting
        .setName("Obsidian settings")
        .setDesc(
          "Sync core settings, hotkeys, appearance, themes, and snippets. Workspace layout and LiveSync settings stay excluded automatically.",
        )
        .addToggle((toggle) => {
          toggle.setValue(state.syncObsidianSettings).onChange(async (enabled) => {
            state = { ...state, syncObsidianSettings: enabled };
            await persist();
          });
        });
    });

    const plugins = discoverInstalledPlugins(this.app);
    const pluginGroup = new SettingGroup(contentEl).setHeading("Community plugins");
    if (plugins.length === 0) {
      pluginGroup.addSetting((setting) => {
        setting.setName("No community plugins installed").setDesc("Install plugins in Obsidian to sync them.");
      });
      return;
    }

    for (const discovered of plugins) {
      const isSelected = state.syncedPluginIds.includes(discovered.id);
      const detail = discovered.version ? `v${discovered.version}` : discovered.id;
      pluginGroup.addSetting((setting) => {
        setting
          .setName(discovered.name)
          .setDesc(`${detail} — syncs plugin files, settings, and hidden data automatically`)
          .addToggle((toggle) => {
            toggle.setValue(isSelected).onChange(async (enabled) => {
              const nextIds = enabled
                ? [...new Set([...state.syncedPluginIds, discovered.id])]
                : state.syncedPluginIds.filter((id) => id !== discovered.id);
              state = { ...state, syncedPluginIds: nextIds };
              await persist();
            });
          });
      });
    }
  }
}
