import { afterEach, describe, expect, it, vi } from "vitest";
import { combineOnUpdate, type OnUpdateFunc } from "./SettingPane";

const maintenanceHarness = vi.hoisted(() => ({
    createdSettings: [] as Array<{
        name: string;
        description?: string;
        click?: () => Promise<void>;
        buttonText?: string;
        disabled?: boolean;
        toggleKey?: string;
        onUpdate?: OnUpdateFunc;
    }>,
    logger: vi.fn(),
    notice: vi.fn(),
}));

vi.mock("@/common/events.ts", () => ({
    EVENT_REQUEST_PERFORM_GC_V3: "request-gc-v3",
    eventHub: { emitEvent: vi.fn() },
}));
vi.mock("@/common/translation", () => ({
    $msg: (message: string, replacements?: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(replacements ?? {})) {
            message = message.split(String.fromCharCode(36) + "{" + key + "}").join(String(value));
        }
        return message;
    },
}));
vi.mock("@/deps.ts", () => ({
    Notice: class {
        constructor(message: string) {
            maintenanceHarness.notice(message);
        }
    },
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/logger", () => ({
    LOG_LEVEL_NOTICE: "notice",
    LOG_LEVEL_VERBOSE: "verbose",
    Logger: maintenanceHarness.logger,
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/types", () => ({
    FlagFilesHumanReadable: {
        FETCH_ALL: "fetch-all",
        REBUILD_ALL: "rebuild-all",
    },
    FlagFilesOriginal: { SUSPEND_ALL: "suspend-all" },
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/utils", () => ({
    fireAndForget: (operation: Promise<unknown>) => operation,
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator", () => ({
    LiveSyncCouchDBReplicator: class {},
}));
vi.mock("./LiveSyncSetting.ts", () => ({
    LiveSyncSetting: class {
        name = "";
        description?: string;
        buttonText?: string;
        disabled?: boolean;
        click?: () => Promise<void>;
        toggleKey?: string;
        onUpdate?: OnUpdateFunc;

        constructor() {
            maintenanceHarness.createdSettings.push(this);
        }

        setName(name: string) {
            this.name = name;
            return this;
        }

        setDesc(description: string) {
            this.description = description;
            return this;
        }

        autoWireToggle(key: string) {
            this.toggleKey = key;
            return this;
        }

        addButton(callback: (button: this) => void) {
            callback(this);
            return this;
        }

        setButtonText(buttonText: string) {
            this.buttonText = buttonText;
            return this;
        }

        setDisabled(disabled: boolean) {
            this.disabled = disabled;
            return this;
        }

        setCta() {
            return this;
        }

        onClick(callback: () => Promise<void>) {
            this.click = callback;
            return this;
        }

        addOnUpdate(onUpdate: OnUpdateFunc) {
            this.onUpdate = this.onUpdate ? combineOnUpdate(this.onUpdate, onUpdate) : onUpdate;
            return this;
        }
    },
}));
vi.mock("./settingComponentStyles.ts", () => ({
    setButtonDestructiveState: <T>(button: T) => button,
}));
import { paneMaintenance } from "./PaneMaintenance.ts";

afterEach(() => {
    maintenanceHarness.createdSettings.length = 0;
    maintenanceHarness.logger.mockClear();
    maintenanceHarness.notice.mockClear();
    vi.clearAllMocks();
});

function registerLocalResetActions() {
    const database = {
        localDatabaseDirect: {} as object | null,
        isDatabaseReady: () => database.localDatabaseDirect !== null,
        resetDatabase: vi.fn(
            async (_options?: { cancelPendingUse: true }): Promise<boolean> => database.localDatabaseDirect !== null
        ),
    };
    const askYesNoDialog = vi.fn(async () => "yes");
    const saveAllDirtySettings = vi.fn();
    const resetEditingSettings = vi.fn();
    const updateSettings = vi.fn(async (reset: () => { isConfigured?: boolean }, _save: boolean) => {
        expect(reset().isConfigured).toBe(false);
    });
    const setSuspended = vi.fn();
    const askSelectStringDialogue = vi.fn(async () => "Restart Obsidian");
    const resetIsReady = vi.fn();
    const initialiseDatabase = vi.fn(async () => true);
    const performRestart = vi.fn();
    const askRestart = vi.fn();
    const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
        then(callback: (paneEl: HTMLElement) => void) {
            if (heading === "Reset") {
                callback({} as HTMLElement);
            }
            return Promise.resolve();
        },
    }));
    const host = {
        createEl: vi.fn(),
        isConfiguredAs: () => true,
        saveAllDirtySettings,
        resetEditingSettings,
        services: {
            UI: { confirm: { askYesNoDialog, askSelectStringDialogue } },
            appLifecycle: { askRestart, performRestart, resetIsReady, setSuspended },
            database,
            setting: { updateSettings },
            databaseEvents: { initialiseDatabase },
        },
    };

    paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);
    const setting = maintenanceHarness.createdSettings.find(
        ({ name }) => name === "Delete local database to reset or uninstall Self-hosted LiveSync"
    );
    if (!setting?.click) {
        throw new Error("Delete local database action was not registered");
    }

    const discard = maintenanceHarness.createdSettings.find(
        ({ name }) => name === "obsidianLiveSyncSettingTab.nameDiscardSettings"
    );
    if (!discard?.click) throw new Error("Discard settings action was not registered");
    return {
        click: setting.click,
        discard: discard.click,
        actions: [setting, discard],
        database,
        resetDatabase: database.resetDatabase,
        resetIsReady,
        initialiseDatabase,
        performRestart,
        askRestart,
        askYesNoDialog,
        saveAllDirtySettings,
        resetEditingSettings,
        updateSettings,
        setSuspended,
        askSelectStringDialogue,
    };
}

describe("paneMaintenance", () => {

    it("disables both reset actions while the database is closed and guards stale clicks", async () => {
        const reset = registerLocalResetActions();
        reset.database.localDatabaseDirect = null;
        for (const action of reset.actions) {
            expect(action.onUpdate?.().disabled).toBe(true);
        }
        await reset.click();
        await reset.discard();
        expect(reset.askYesNoDialog).not.toHaveBeenCalled();
        expect(reset.resetIsReady).not.toHaveBeenCalled();
        expect(reset.saveAllDirtySettings).not.toHaveBeenCalled();
        expect(reset.updateSettings).not.toHaveBeenCalled();
        expect(reset.setSuspended).not.toHaveBeenCalled();
        expect(reset.performRestart).not.toHaveBeenCalled();
        expect(reset.resetDatabase).not.toHaveBeenCalled();
        expect(reset.askRestart).not.toHaveBeenCalled();

        reset.database.localDatabaseDirect = {};
        for (const action of reset.actions) {
            expect(action.onUpdate?.().disabled).toBe(false);
        }
    });

    it("leaves the running Vault untouched when Discard is cancelled", async () => {
        const reset = registerLocalResetActions();
        reset.askYesNoDialog.mockResolvedValueOnce("no");
        await reset.discard();
        expect(reset.askYesNoDialog).toHaveBeenCalledExactlyOnceWith(
            expect.stringMatching(/Unsaved changes to settings will be discarded\.[\s\S]*restart/),
            { defaultOption: "No" }
        );
        expect(reset.setSuspended).not.toHaveBeenCalled();
        expect(reset.resetEditingSettings).not.toHaveBeenCalled();
        expect(reset.updateSettings).not.toHaveBeenCalled();
        expect(reset.resetDatabase).not.toHaveBeenCalled();
        expect(reset.performRestart).not.toHaveBeenCalled();
    });

    it("discards the draft, saves only the fresh settings, resets, and restarts without a second question", async () => {
        const reset = registerLocalResetActions();
        reset.askYesNoDialog.mockImplementationOnce(async () => {
            // Reopening the same Vault can replace the connection while confirmation is open.
            reset.database.localDatabaseDirect = {};
            return "yes";
        });
        await reset.discard();
        expect(reset.setSuspended).toHaveBeenCalledExactlyOnceWith(true);
        expect(reset.resetIsReady).toHaveBeenCalledOnce();
        expect(reset.setSuspended).toHaveBeenCalledBefore(reset.updateSettings);
        expect(reset.resetEditingSettings).toHaveBeenCalledOnce();
        expect(reset.saveAllDirtySettings).not.toHaveBeenCalled();
        expect(reset.updateSettings).toHaveBeenCalledExactlyOnceWith(expect.any(Function), true);
        expect(reset.updateSettings).toHaveBeenCalledBefore(reset.resetDatabase);
        expect(reset.resetDatabase).toHaveBeenCalledExactlyOnceWith({ cancelPendingUse: true });
        expect(reset.resetDatabase).toHaveBeenCalledBefore(reset.performRestart);
        expect(reset.askRestart).not.toHaveBeenCalled();
        expect(reset.askSelectStringDialogue).not.toHaveBeenCalled();
        expect(reset.performRestart).toHaveBeenCalledOnce();
    });

    it("leaves the database alone if the settings reset cannot be saved", async () => {
        const reset = registerLocalResetActions();
        reset.updateSettings.mockRejectedValueOnce(new Error("write failed"));
        await reset.discard();
        expect(reset.resetDatabase).not.toHaveBeenCalled();
        expect(reset.performRestart).not.toHaveBeenCalled();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(expect.stringContaining("could not be saved"), "notice");
    });

    it.each(["closed", "refused", "exception"])(
        "reports an incomplete Discard before restarting (%s)",
        async (failure) => {
            const reset = registerLocalResetActions();
            if (failure === "closed") {
                reset.updateSettings.mockImplementationOnce(async () => {
                    reset.database.localDatabaseDirect = null;
                });
            } else if (failure === "refused") {
                reset.resetDatabase.mockResolvedValueOnce(false);
            } else {
                reset.resetDatabase.mockRejectedValueOnce(new Error("reset failed"));
            }
            await reset.discard();
            expect(reset.updateSettings).toHaveBeenCalledOnce();
            expect(reset.resetDatabase).toHaveBeenCalledExactlyOnceWith({ cancelPendingUse: true });
            expect(reset.askSelectStringDialogue).toHaveBeenCalledExactlyOnceWith(
                expect.stringContaining("local database"),
                ["Restart Obsidian"],
                { defaultAction: "Restart Obsidian" }
            );
            expect(reset.askSelectStringDialogue).toHaveBeenCalledBefore(reset.performRestart);
            expect(reset.performRestart).toHaveBeenCalledOnce();
            expect(reset.askRestart).not.toHaveBeenCalled();
        }
    );

    it.each(["completed", "incomplete", "exception"] as const)(
        "marks the application not ready before local database deletion (%s)",
        async (outcome) => {
            const { click, resetDatabase, resetIsReady, initialiseDatabase, performRestart, askRestart } =
                registerLocalResetActions();
            if (outcome === "exception") {
                const error = new Error("reset failed");
                resetDatabase.mockRejectedValue(error);
                await expect(click()).rejects.toBe(error);
            } else {
                resetDatabase.mockResolvedValue(outcome === "completed");
                await click();
            }

            expect(resetIsReady).toHaveBeenCalledOnce();
            expect(resetIsReady).toHaveBeenCalledBefore(resetDatabase);
            expect(resetDatabase).toHaveBeenCalledExactlyOnceWith({ cancelPendingUse: true });
            expect(initialiseDatabase).not.toHaveBeenCalled();
            expect(performRestart).not.toHaveBeenCalled();
            expect(askRestart).not.toHaveBeenCalled();
            expect(maintenanceHarness.logger).not.toHaveBeenCalledWith(
                "Ui.Common.LocalDatabaseInitialisationFailed",
                "notice"
            );
            const failureNotice = "The local database reset did not complete.";
            if (outcome === "completed") {
                expect(maintenanceHarness.logger).not.toHaveBeenCalledWith(failureNotice, "notice");
            } else {
                expect(maintenanceHarness.logger).toHaveBeenCalledWith(failureNotice, "notice");
            }
        }
    );
});
