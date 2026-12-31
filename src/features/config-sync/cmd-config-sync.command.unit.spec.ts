import { describe, expect, it, vi } from "bun:test";

const { onEvent } = vi.hoisted(() => ({
  onEvent: vi.fn<(event: string, callback: () => void) => void>(),
}));

vi.mock("@/deps.ts", () => ({
  addIcon: vi.fn(),
  diff_match_patch: class DiffMatchPatch {},
  normalizePath: vi.fn((path: string) => path),
  parseYaml: vi.fn(),
  Platform: {},
}));
vi.mock("./plugin-dialog-modal.ts", () => ({
  PluginDialogModal: class PluginDialogModal {},
}));
vi.mock("@/features/hidden-file-common/json-resolve-modal.ts", () => ({
  JsonResolveModal: class JsonResolveModal {},
}));
vi.mock("@/modules/features/interactive-conflict-resolving/conflict-resolve-modal.ts", () => ({
  ConflictResolveModal: class ConflictResolveModal {},
}));
vi.mock("@/features/livesync-commands.ts", () => ({
  LiveSyncCommands: class LiveSyncCommands {
    core!: { services: unknown };
    get services() {
      return this.core.services;
    }
  },
}));
vi.mock("@/common/types.ts", () => ({
  ICXHeader: "ix:",
  PERIODIC_PLUGIN_SWEEP: 60,
}));
vi.mock("@/common/utils.ts", () => ({
  cancelTask: vi.fn(),
  EVEN: Symbol("even"),
  isCustomisationSyncMetadata: vi.fn(),
  isPluginMetadata: vi.fn(),
  scheduleTask: vi.fn(),
}));
vi.mock("@/common/periodic-processor.ts", () => ({
  PeriodicProcessor: class PeriodicProcessor {},
}));
vi.mock("@/common/events.ts", () => ({
  EVENT_REQUEST_OPEN_PLUGIN_SYNC_DIALOG: "open-plugin-sync",
  eventHub: {
    onEvent,
  },
}));
vi.mock("@/common/translation", () => ({
  $msg: vi.fn((message: string) => message),
}));
vi.mock("@/features/hidden-file-common/obsidian-community-plugins.ts", () => ({
  getObsidianCommunityPluginManager: vi.fn(),
}));

import { cancelTask } from "@/common/utils.ts";
import { EVENT_REQUEST_OPEN_PLUGIN_SYNC_DIALOG, eventHub } from "@/common/events.ts";
import type { DocumentID, FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { ConfigSync, PluginDataExDisplayV2 } from "./cmd-config-sync";

describe("ConfigSync commands", () => {
  it("shows the Customisation Sync command only whilst the feature is enabled", () => {
    const commands: Array<{
      id: string;
      checkCallback?: (checking: boolean) => boolean | void;
    }> = [];
    const settings = {
      usePluginSync: false,
    };
    const showPluginSyncModal = vi.fn();
    const addRibbonIcon = vi.fn();
    onEvent.mockClear();
    const configSync = Object.create(ConfigSync.prototype) as ConfigSync;
    Object.assign(configSync, {
      core: {
        settings,
        services: {
          API: {
            addCommand: vi.fn((command) => commands.push(command)),
            addRibbonIcon,
          },
        },
      },
      addRibbonIcon,
      showPluginSyncModal,
    });

    configSync.onload();

    expect(addRibbonIcon).not.toHaveBeenCalled();
    const command = commands.find(({ id }) => id === "livesync-plugin-dialog-ex");
    expect(command?.checkCallback?.(true)).toBe(false);

    settings.usePluginSync = true;
    expect(command?.checkCallback?.(true)).toBe(true);
    expect(showPluginSyncModal).not.toHaveBeenCalled();
    expect(command?.checkCallback?.(false)).toBe(true);
    expect(showPluginSyncModal).toHaveBeenCalledOnce();
    expect(eventHub.onEvent).toHaveBeenCalledWith(EVENT_REQUEST_OPEN_PLUGIN_SYNC_DIALOG, expect.any(Function));
    const onOpen = onEvent.mock.calls.find(([event]) => event === EVENT_REQUEST_OPEN_PLUGIN_SYNC_DIALOG)![1];
    onOpen();
    expect(showPluginSyncModal).toHaveBeenCalledTimes(2);
  });

  it("cancels the pending configuration Notice before releasing its owned UI", async () => {
    const notices = { hide: vi.fn() };
    const periodicPluginSweepProcessor = { disable: vi.fn() };
    const configSync = Object.create(ConfigSync.prototype) as ConfigSync;
    Object.assign(configSync, {
      core: {
        services: {
          context: { notices },
        },
      },
      periodicPluginSweepProcessor,
      pluginList: [],
      pluginListGeneration: 0,
      loadedManifest_mTime: new Map(),
      pluginScanProcessor: { clearPending: vi.fn(), stop: vi.fn(async () => {}) },
    });

    await configSync.onunload();

    expect(cancelTask).toHaveBeenCalledWith("config-sync:updated-configuration");
    expect(notices.hide).toHaveBeenCalledWith("config-sync:updated-configuration");
    expect(periodicPluginSweepProcessor.disable).toHaveBeenCalledOnce();
  });
});

describe("PluginDataExDisplayV2", () => {
  const entryWithModifiedTimes = (mtimes: number[]) =>
    new PluginDataExDisplayV2({
      documentPath: "ix:device/plugin_main/example" as FilePathWithPrefix,
      category: "PLUGIN_MAIN",
      name: "example",
      term: "device",
      mtime: 0,
      files: mtimes.map((mtime, index) => ({
        _id: `member-${index}` as DocumentID,
        path: `ix:device/plugin_main/example%file-${index}` as FilePathWithPrefix,
        filename: `file-${index}`,
        ctime: mtime,
        mtime,
        size: 0,
        datatype: "newnote",
        data: [],
      })),
    });

  it("averages millisecond modification times without truncating them to 32 bits", () => {
    const mtime = Date.UTC(2026, 8, 15);
    expect(entryWithModifiedTimes([mtime, mtime, mtime]).mtime).toBe(mtime);
  });

  it("keeps a newer copy newer than an older one", () => {
    const newer = entryWithModifiedTimes([Date.UTC(2026, 8, 15)]);
    const older = entryWithModifiedTimes([Date.UTC(2026, 8, 2)]);
    expect(newer.mtime).toBeGreaterThan(older.mtime);
  });
});
