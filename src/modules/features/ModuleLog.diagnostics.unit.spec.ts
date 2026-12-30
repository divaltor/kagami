import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";

vi.mock("@/deps.ts", () => ({
    addIcon: vi.fn(),
    debounce: (callback: () => void) => callback,
    normalizePath: (path: string) => path,
    Notice: class {},
    stringifyYaml: vi.fn(),
}));
vi.mock("./Log/LogPaneView.ts", () => ({ LogPaneView: class {}, VIEW_TYPE_LOG: "log" }));
vi.mock("@/modules/features/ModuleLog/diagnostics/reportTool.ts", () => ({ generateReport: vi.fn() }));
vi.mock("@/common/utils.ts", () => ({ isValidPath: () => true }));
vi.mock("@/common/translation", () => ({ $msg: (key: string) => key }));
vi.mock("@/common/events.ts", () => ({
    EVENT_FILE_RENAMED: "renamed",
    EVENT_LAYOUT_READY: "ready",
    EVENT_LEAF_ACTIVE_CHANGED: "active",
    EVENT_ON_UNRESOLVED_ERROR: "error",
    eventHub: { onEvent: vi.fn() },
}));

async function harness(verbose = false, lessInformation = false) {
    const { ModuleLog } = await import("./ModuleLog.ts");
    const { reactiveSource } = await import("octagonal-wheels/dataobject/reactive");
    const { logMessages } = await import("@vrtmrz/livesync-commonlib/compat/mock_and_interop/stores");
    logMessages.value = [];
    const notices = { show: vi.fn() };
    const module = Object.assign(Object.create(ModuleLog.prototype), {
        core: {
            settings: { showVerboseLog: verbose, lessInformationInLog: lessInformation },
            services: { vault: { getVaultName: () => "fixture" }, context: { notices } },
        },
        statusLog: reactiveSource("existing status"),
        logLines: [],
        notifies: {},
    }) as InstanceType<typeof ModuleLog>;
    const { LOG_LEVEL_VERBOSE, LOG_LEVEL_INFO } = await import("@vrtmrz/livesync-commonlib/compat/common/types");
    return { module, notices, logMessages, LOG_LEVEL_VERBOSE, LOG_LEVEL_INFO } as const;
}

describe("log visibility routing", () => {
    beforeEach(() => vi.resetModules());
    afterEach(() => vi.unstubAllGlobals());

    it("preserves normal log routing", async () => {
        const { module, logMessages, LOG_LEVEL_INFO } = await harness();
        module.__addLog("Normal operation", LOG_LEVEL_INFO);
        expect(logMessages.value).toEqual([expect.stringContaining("Normal operation")]);
        expect(module.statusLog.value).toBe("Normal operation");
        expect(module.logLines).toHaveLength(1);
    });
});
