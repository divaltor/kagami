import { describe, expect, it, vi } from "bun:test";
import type { App } from "@/deps";
import { KAGAMI_SETUP_URI_BASE, normaliseSetupURIForDecode, toKagamiSetupURI } from "./setupUriFormat";
import { disableOfficialLiveSync, isOfficialLiveSyncEnabled } from "./legacyPluginCoexistence";

describe("setupUriFormat", () => {
  it("rewrites official LiveSync Setup URIs to Kagami protocol URIs", () => {
    expect(toKagamiSetupURI("obsidian://setuplivesync?settings=%25%24abc ")).toBe(
      `${KAGAMI_SETUP_URI_BASE}%25%24abc`,
    );
    expect(toKagamiSetupURI("obsidian://setupkagami?settings=%25%24abc")).toBe(
      "obsidian://setupkagami?settings=%25%24abc",
    );
  });

  it("normalises both Kagami and official LiveSync Setup URIs for decoding", () => {
    expect(normaliseSetupURIForDecode("  obsidian://setupkagami?settings=%25%24xyz  ")).toBe(
      "obsidian://setuplivesync?settings=%25%24xyz",
    );
    expect(normaliseSetupURIForDecode("obsidian://setuplivesync?settings=%25%24xyz")).toBe(
      "obsidian://setuplivesync?settings=%25%24xyz",
    );
  });
});

describe("legacyPluginCoexistence", () => {
  it("detects and disables upstream Self-hosted LiveSync safely", async () => {
    const disablePluginAndSave = vi.fn(async () => {});
    const app = {
      plugins: {
        enabledPlugins: new Set(["kagami", "obsidian-livesync"]),
        disablePluginAndSave,
      },
    } as unknown as App;

    expect(isOfficialLiveSyncEnabled(app)).toBe(true);
    await expect(disableOfficialLiveSync(app)).resolves.toBe(true);
    expect(disablePluginAndSave).toHaveBeenCalledWith("obsidian-livesync");

    const cleanApp = { plugins: { enabledPlugins: new Set(["kagami"]) } } as unknown as App;
    expect(isOfficialLiveSyncEnabled(cleanApp)).toBe(false);
    expect(isOfficialLiveSyncEnabled(undefined)).toBe(false);
  });
});
