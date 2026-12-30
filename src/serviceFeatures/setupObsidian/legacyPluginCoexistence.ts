import type { App } from "@/deps";

export const OFFICIAL_LIVESYNC_PLUGIN_ID = "obsidian-livesync";

function getPluginManager(app: App | undefined): Record<string, unknown> | undefined {
  if (!app) return undefined;
  const manager: unknown = Reflect.get(app, "plugins");
  return typeof manager === "object" && manager !== null ? (manager as Record<string, unknown>) : undefined;
}

/** Whether upstream Self-hosted LiveSync (`obsidian-livesync`) is currently enabled in this vault. */
export function isOfficialLiveSyncEnabled(app: App | undefined): boolean {
  const manager = getPluginManager(app);
  const enabled = manager?.enabledPlugins;
  return enabled instanceof Set && enabled.has(OFFICIAL_LIVESYNC_PLUGIN_ID);
}

/** Disable upstream Self-hosted LiveSync (`obsidian-livesync`) to prevent dual-sync conflicts. */
export async function disableOfficialLiveSync(app: App | undefined): Promise<boolean> {
  const manager = getPluginManager(app);
  if (!manager) return false;
  const disableAndSave = manager.disablePluginAndSave;
  if (typeof disableAndSave === "function") {
    await Promise.resolve(Reflect.apply(disableAndSave, manager, [OFFICIAL_LIVESYNC_PLUGIN_ID]));
    return true;
  }
  const unload = manager.unloadPlugin;
  if (typeof unload === "function") {
    await Promise.resolve(Reflect.apply(unload, manager, [OFFICIAL_LIVESYNC_PLUGIN_ID]));
    return true;
  }
  return false;
}
