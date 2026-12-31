import { describe, expect, it } from "bun:test";
import type { App } from "@/deps.ts";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
  buildVaultPluginSyncPatch,
  discoverInstalledPlugins,
  formatVaultPluginSyncSummary,
  readVaultPluginSyncState,
} from "./vault-plugin-sync.ts";

function mockApp(
  manifests: Record<string, { id: string; name: string; version?: string }>,
  enabled: string[] = [],
): App {
  return {
    plugins: {
      manifests,
      enabledPlugins: new Set(enabled),
      loadPlugin: async () => {},
      unloadPlugin: async () => {},
    },
  } as unknown as App;
}

describe("vaultPluginSync", () => {
  it("discovers installed community plugins alphabetically and excludes kagami and obsidian-livesync", () => {
    const app = mockApp(
      {
        kagami: { id: "kagami", name: "Kagami", version: "1.0.59" },
        "obsidian-livesync": { id: "obsidian-livesync", name: "Self-hosted LiveSync", version: "1.0.59" },
        templater: { id: "templater", name: "Templater", version: "2.0.0" },
        dataview: { id: "dataview", name: "Dataview", version: "0.5.68" },
      },
      ["dataview"],
    );

    expect(discoverInstalledPlugins(app)).toEqual([
      { id: "dataview", name: "Dataview", version: "0.5.68", enabled: true },
      { id: "templater", name: "Templater", version: "2.0.0", enabled: false },
    ]);
  });

  it("returns an empty plugin list when Obsidian community plugin manager is unavailable", () => {
    expect(discoverInstalledPlugins({} as App)).toEqual([]);
  });

  it("round-trips Obsidian settings and plugin selections through Hidden File Sync patterns", () => {
    const patch = buildVaultPluginSyncPatch(
      {
        syncObsidianSettings: true,
        syncedPluginIds: ["dataview", "obsidian-excalidraw.plugin", "obsidian-livesync"],
      },
      ".obsidian",
    );

    expect(patch.syncInternalFiles).toBe(true);
    expect(patch.usePluginSync).toBe(false);
    expect(patch.syncInternalFilesIgnorePatterns).toContain("\\/obsidian-livesync\\/");
    expect(patch.syncInternalFilesIgnorePatterns).toContain("\\/workspace\\.json$");

    const restored = readVaultPluginSyncState(
      patch as Pick<ObsidianLiveSyncSettings, "syncInternalFiles" | "syncInternalFilesTargetPatterns">,
      ".obsidian",
    );
    expect(restored).toEqual({
      syncObsidianSettings: true,
      syncedPluginIds: ["dataview", "obsidian-excalidraw.plugin"],
    });
  });

  it("disables syncInternalFiles when both Obsidian settings and all plugins are off", () => {
    const patch = buildVaultPluginSyncPatch({ syncObsidianSettings: false, syncedPluginIds: [] }, ".obsidian");
    expect(patch.syncInternalFiles).toBe(false);
    expect<string | undefined>(patch.syncInternalFilesTargetPatterns).toBe("");
    expect(
      readVaultPluginSyncState(
        patch as Pick<ObsidianLiveSyncSettings, "syncInternalFiles" | "syncInternalFilesTargetPatterns">,
        ".obsidian",
      ),
    ).toEqual({ syncObsidianSettings: false, syncedPluginIds: [] });
  });

  it("formats concise status summaries", () => {
    expect(formatVaultPluginSyncSummary({ syncObsidianSettings: false, syncedPluginIds: [] })).toBe("Off");
    expect(formatVaultPluginSyncSummary({ syncObsidianSettings: true, syncedPluginIds: [] })).toBe("Settings");
    expect(formatVaultPluginSyncSummary({ syncObsidianSettings: false, syncedPluginIds: ["dataview"] })).toBe(
      "1 plugin",
    );
    expect(
      formatVaultPluginSyncSummary({ syncObsidianSettings: true, syncedPluginIds: ["dataview", "templater"] }),
    ).toBe("Settings + 2 plugins");
  });
});
