import type { App } from "@/deps.ts";
import type { CustomRegExpSource, ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { constructCustomRegExpList, splitCustomRegExpList } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { getObsidianCommunityPluginManager } from "@/features/hidden-file-common/obsidian-community-plugins.ts";

export interface DiscoveredPlugin {
  id: string;
  name: string;
  version?: string;
  enabled: boolean;
}

export interface VaultPluginSyncState {
  syncObsidianSettings: boolean;
  syncedPluginIds: string[];
}

const EXCLUDED_SELF_PLUGIN_IDS = new Set(["kagami", "obsidian-livesync"]);

export const DEFAULT_VAULT_SYNC_IGNORE_PATTERNS =
  "\\/node_modules\\/, \\/\\.git\\/, ^\\.git\\/, \\/kagami\\/, \\/obsidian-livesync\\/, \\/workspace$, \\/workspace\\.json$, \\/workspace-mobile\\.json$";

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normaliseConfigDir(configDir: string): string {
  // oxlint-disable-next-line obsidianmd/hardcoded-config-path -- Obsidian default when `Vault#configDir` is blank.
  return configDir.replace(/^\/+|\/+$/g, "") || ".obsidian";
}

function obsidianSettingsPatterns(configDir: string): string[] {
  const dir = escapeRegExp(normaliseConfigDir(configDir));
  return [`^${dir}\\/[^/]+\\.json$`, `^${dir}\\/themes\\/`, `^${dir}\\/snippets\\/`];
}

function pluginPattern(configDir: string, pluginId: string): string {
  const dir = escapeRegExp(normaliseConfigDir(configDir));
  const escapedId = escapeRegExp(pluginId);
  return `^${dir}\\/plugins\\/${escapedId}\\/`;
}

function extractPluginIdFromPattern(configDir: string, pattern: string): string | undefined {
  const dir = escapeRegExp(normaliseConfigDir(configDir));
  const prefix = `^${dir}\\/plugins\\/`;
  if (!pattern.startsWith(prefix) || !pattern.endsWith("\\/")) {
    return undefined;
  }
  const rawId = pattern.slice(prefix.length, -2);
  if (!rawId) return undefined;
  // Unescape regex-escaped literals back into the plugin ID.
  const unescaped = rawId.replace(/\\([.*+?^${}()|[\]\\])/g, "$1");
  if (!unescaped || unescaped.includes("/") || EXCLUDED_SELF_PLUGIN_IDS.has(unescaped)) {
    return undefined;
  }
  return unescaped;
}

/** Auto-discover installed community plugins (excluding LiveSync itself), sorted alphabetically. */
export function discoverInstalledPlugins(app: App): DiscoveredPlugin[] {
  try {
    const manager = getObsidianCommunityPluginManager(app);
    return manager.manifests
      .filter((manifest) => !EXCLUDED_SELF_PLUGIN_IDS.has(manifest.id))
      .map((manifest) => ({
        id: manifest.id,
        name: manifest.name || manifest.id,
        version: manifest.version,
        enabled: manager.enabledPlugins.has(manifest.id),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/** Derive the simplified Vault & plugin sync state from persisted Hidden File Sync settings. */
export function readVaultPluginSyncState(
  settings: Pick<ObsidianLiveSyncSettings, "syncInternalFiles" | "syncInternalFilesTargetPatterns">,
  configDir: string,
): VaultPluginSyncState {
  if (!settings.syncInternalFiles) {
    return { syncObsidianSettings: false, syncedPluginIds: [] };
  }
  const patterns = splitCustomRegExpList(settings.syncInternalFilesTargetPatterns, ",");
  const expectedSettingsPatterns = obsidianSettingsPatterns(configDir);
  const syncObsidianSettings = expectedSettingsPatterns.every((expected) =>
    patterns.includes(expected as CustomRegExpSource),
  );
  const syncedPluginIds: string[] = [];
  for (const pattern of patterns) {
    const pluginId = extractPluginIdFromPattern(configDir, pattern);
    if (pluginId && !syncedPluginIds.includes(pluginId)) {
      syncedPluginIds.push(pluginId);
    }
  }
  return { syncObsidianSettings, syncedPluginIds };
}

/** Build the partial ObsidianLiveSyncSettings patch for the simplified Vault & plugin sync state. */
export function buildVaultPluginSyncPatch(
  state: VaultPluginSyncState,
  configDir: string,
  existingIgnorePatterns?: ObsidianLiveSyncSettings["syncInternalFilesIgnorePatterns"],
): Partial<ObsidianLiveSyncSettings> {
  const uniquePluginIds = [...new Set(state.syncedPluginIds)].filter((id) => id && !EXCLUDED_SELF_PLUGIN_IDS.has(id));
  const enabled = state.syncObsidianSettings || uniquePluginIds.length > 0;
  const targets: string[] = [];
  if (state.syncObsidianSettings) {
    targets.push(...obsidianSettingsPatterns(configDir));
  }
  for (const pluginId of uniquePluginIds) {
    targets.push(pluginPattern(configDir, pluginId));
  }

  const baseIgnores = splitCustomRegExpList(
    DEFAULT_VAULT_SYNC_IGNORE_PATTERNS as ObsidianLiveSyncSettings["syncInternalFilesIgnorePatterns"],
    ",",
  );
  const currentIgnores = existingIgnorePatterns ? splitCustomRegExpList(existingIgnorePatterns, ",") : [];
  const mergedIgnores = [...new Set<CustomRegExpSource>([...baseIgnores, ...currentIgnores])];

  return {
    syncInternalFiles: enabled,
    usePluginSync: false,
    syncInternalFilesTargetPatterns: constructCustomRegExpList(targets as CustomRegExpSource[], ","),
    syncInternalFilesIgnorePatterns: constructCustomRegExpList(mergedIgnores, ","),
  };
}

/** Concise status string for Obsidian 1.13.1 SettingDefinitionPage.displayValue. */
export function formatVaultPluginSyncSummary(state: VaultPluginSyncState): string {
  const count = state.syncedPluginIds.length;
  if (!state.syncObsidianSettings && count === 0) return "Off";
  if (state.syncObsidianSettings && count === 0) return "Settings";
  if (!state.syncObsidianSettings) return count === 1 ? "1 plugin" : `${count} plugins`;
  return count === 1 ? "Settings + 1 plugin" : `Settings + ${count} plugins`;
}
