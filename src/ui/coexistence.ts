import { z } from "zod";
import type { App } from "@/deps";

export const OFFICIAL_LIVESYNC_PLUGIN_ID = "obsidian-livesync";

const pluginManagerSchema = z.looseObject({
  enabledPlugins: z.instanceof(Set).optional(),
  disablePluginAndSave: z.unknown().optional(),
  unloadPlugin: z.unknown().optional(),
});

const appWithPluginsSchema = z.looseObject({
  plugins: pluginManagerSchema.optional(),
});

function isPluginAction(value: unknown): value is (id: string) => Promise<void> | void {
  return typeof value === "function";
}

function getPluginManager(app: App | undefined) {
  const parsed = appWithPluginsSchema.safeParse(app);
  return parsed.success ? parsed.data.plugins : undefined;
}

export function isOfficialLiveSyncEnabled(app: App | undefined): boolean {
  const enabled = getPluginManager(app)?.enabledPlugins;
  return enabled !== undefined && enabled.has(OFFICIAL_LIVESYNC_PLUGIN_ID);
}

export async function disableOfficialLiveSync(app: App | undefined): Promise<boolean> {
  const manager = getPluginManager(app);
  if (manager === undefined) return false;
  if (isPluginAction(manager.disablePluginAndSave)) {
    await manager.disablePluginAndSave(OFFICIAL_LIVESYNC_PLUGIN_ID);
    return true;
  }
  if (isPluginAction(manager.unloadPlugin)) {
    await manager.unloadPlugin(OFFICIAL_LIVESYNC_PLUGIN_ID);
    return true;
  }
  return false;
}
