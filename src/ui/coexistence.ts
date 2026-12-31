import type { App } from "obsidian";
import { z } from "zod";

export * as Coexistence from "@/ui/coexistence";

const LIVESYNC_PLUGIN_ID = "obsidian-livesync";

type PluginAction = (id: string) => Promise<void> | void;

const PluginAction = z.custom<PluginAction>(isPluginAction);

const AppWithPlugins = z.looseObject({
  plugins: z.looseObject({
    enabledPlugins: z.instanceof(Set).optional(),
    disablePluginAndSave: PluginAction.optional(),
    unloadPlugin: PluginAction.optional(),
  }),
});

export function isLiveSyncEnabled(app: App): boolean {
  const parsed = AppWithPlugins.safeParse(app);
  return parsed.success && parsed.data.plugins.enabledPlugins?.has(LIVESYNC_PLUGIN_ID) === true;
}

export async function disableLiveSync(app: App): Promise<boolean> {
  const parsed = AppWithPlugins.safeParse(app);
  if (!parsed.success) return false;
  const plugins = parsed.data.plugins;
  if (plugins.disablePluginAndSave !== undefined) {
    await plugins.disablePluginAndSave(LIVESYNC_PLUGIN_ID);
    return true;
  }
  if (plugins.unloadPlugin === undefined) return false;
  await plugins.unloadPlugin(LIVESYNC_PLUGIN_ID);
  return true;
}

function isPluginAction(value: unknown): value is PluginAction {
  return typeof value === "function";
}
