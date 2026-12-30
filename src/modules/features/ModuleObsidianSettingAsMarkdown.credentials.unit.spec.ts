import { describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import {
    DEFAULT_SETTINGS,
    REMOTE_COUCHDB,
    type ObsidianLiveSyncSettings,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { ConnectionStringParser } from "@vrtmrz/livesync-commonlib/compat/common/ConnectionString";
import { ModuleObsidianSettingsAsMarkdown } from "./ModuleObsidianSettingAsMarkdown";

vi.mock("@/deps", async () => {
    const yaml = await import("yaml");
    return { parseYaml: yaml.parse, stringifyYaml: yaml.stringify };
});

function createHarness(includeCredentials = false, existingFile = false) {
    const settings: ObsidianLiveSyncSettings = {
        ...structuredClone(DEFAULT_SETTINGS),
        remoteType: REMOTE_COUCHDB,
        remoteConfigurations: {},
        activeConfigurationId: "",
        settingSyncFile: "LiveSync/synthetic-settings.md",
        writeCredentialsForSettingSync: includeCredentials,
        couchDB_PASSWORD: "synthetic-export-couch-password",
        encryptedCouchDBConnection: "synthetic-encrypted-connection",
    };
    const files = new Map<string, string>();
    if (existingFile) {
        files.set(
            settings.settingSyncFile,
            "Synthetic note\n````yaml:livesync-setting\n" + stringify(settings) + "\n````\n"
        );
    }
    const storageAccess = {
        isExists: vi.fn(async (path: string) => files.has(path)),
        ensureDir: vi.fn(async () => true),
        readFileText: vi.fn(async (path: string) => files.get(path) ?? ""),
        writeFileAuto: vi.fn(async (path: string, data: string) => {
            files.set(path, data);
            return true;
        }),
    };
    const module = Object.assign(Object.create(ModuleObsidianSettingsAsMarkdown.prototype), {
        core: { settings, storageAccess },
        _log: vi.fn(),
    }) as ModuleObsidianSettingsAsMarkdown;
    return { module, settings, files, storageAccess };
}

describe("ModuleObsidianSettingsAsMarkdown", () => {
    it.each([false, true])(
        "respects the sharing option for new and existing files (existing: %s)",
        async (existingFile) => {
            const { module, settings, files, storageAccess } = createHarness(false, existingFile);
            (settings as any).acceptUnencryptedContent = true;
            await module.saveSettingToMarkdown(settings.settingSyncFile);
            const content = files.get(settings.settingSyncFile)!;
            expect(storageAccess.writeFileAuto).toHaveBeenCalled();
            const written = parse(module.extractSettingFromWholeText(content).body);
            expect(written.acceptUnencryptedContent).toBe(true);
            expect(written).not.toHaveProperty("couchDB_PASSWORD");
            expect(content).not.toContain(settings.encryptedCouchDBConnection);

        }
    );

    it("exports complete connection settings when sharing is enabled", async () => {
        const { module, settings, files } = createHarness(true);
        settings.couchDB_USER = "synthetic-export-couch-user";
        settings.passphrase = "synthetic-export-passphrase";
        (settings as any).acceptUnencryptedContent = true;
        settings.idDerivationKey = "synthetic-export-id-key";
        settings.jwtKey = "synthetic-export-jwt-key";
        settings.jwtKid = "synthetic-export-jwt-kid";
        settings.jwtSub = "synthetic-export-jwt-subject";
        settings.couchDB_CustomHeaders = "X-Couch-Export: synthetic-couch-header";
        const activeUri = ConnectionStringParser.serialize({
            type: "couchdb",
            settings: { ...settings, couchDB_URI: "https://active.synthetic.invalid" },
        });
        const inactiveUri = ConnectionStringParser.serialize({
            type: "couchdb",
            settings: {
                ...settings,
                couchDB_URI: "https://inactive.synthetic.invalid",
                couchDB_PASSWORD: "synthetic-inactive-password",
            },
        });
        settings.activeConfigurationId = "couchdb-active";
        settings.remoteConfigurations = {
            "couchdb-active": {
                id: "couchdb-active",
                name: "Synthetic active profile",
                uri: activeUri,
                isEncrypted: false,
            },
            "couchdb-inactive": {
                id: "couchdb-inactive",
                name: "Synthetic inactive profile",
                uri: inactiveUri,
                isEncrypted: false,
            },
        };
        const originalSettings = structuredClone(settings);
        await module.saveSettingToMarkdown(settings.settingSyncFile);
        const content = files.get(settings.settingSyncFile)!;
        const written = parse(module.extractSettingFromWholeText(content).body);
        expect(written.couchDB_USER).toBe(settings.couchDB_USER);
        expect(written.couchDB_PASSWORD).toBe(settings.couchDB_PASSWORD);
        expect(written.passphrase).toBe(settings.passphrase);
        expect(written.acceptUnencryptedContent).toBe(true);
        expect(written.idDerivationKey).toBe(settings.idDerivationKey);
        expect(written.jwtKey).toBe(settings.jwtKey);
        expect(written.jwtKid).toBe(settings.jwtKid);
        expect(written.jwtSub).toBe(settings.jwtSub);
        expect(written.couchDB_CustomHeaders).toBe(settings.couchDB_CustomHeaders);
        expect(written.remoteConfigurations).toEqual(settings.remoteConfigurations);
        expect(written.activeConfigurationId).toBe(settings.activeConfigurationId);
        expect(content).toContain(
            "When credential export is disabled, connection profiles are omitted. To share them, export the settings manually from the settings screen."
        );
        expect(content).not.toContain(settings.encryptedCouchDBConnection);
        expect(settings).toEqual(originalSettings);
        expect(module._log).not.toHaveBeenCalledWith(
            expect.stringContaining("When credential export is disabled"),
            expect.any(Number)
        );
    });

    it("applies the sharing option to active and inactive profiles", async () => {
        const { module, settings, files } = createHarness(false);
        const activeUri = ConnectionStringParser.serialize({
            type: "couchdb",
            settings: { ...settings, couchDB_URI: "https://active.synthetic.invalid" },
        });
        const inactiveUri = ConnectionStringParser.serialize({
            type: "couchdb",
            settings: {
                ...settings,
                couchDB_URI: "https://inactive.synthetic.invalid",
            },
        });
        const secrets = ["synthetic-inactive-password", settings.couchDB_PASSWORD];
        settings.activeConfigurationId = "active";
        settings.remoteConfigurations = {
            active: { id: "active", name: "Synthetic active profile", uri: activeUri, isEncrypted: false },
            inactive: { id: "inactive", name: "Synthetic inactive profile", uri: inactiveUri, isEncrypted: false },
        };
        await module.saveSettingToMarkdown(settings.settingSyncFile);
        const content = files.get(settings.settingSyncFile)!;
        const written = parse(module.extractSettingFromWholeText(content).body);
        expect(written).not.toHaveProperty("remoteConfigurations");
        expect(written).not.toHaveProperty("activeConfigurationId");
        expect(secrets.filter((value) => content.includes(value))).toEqual([]);
    });

    it("retains local connections when importing ordinary settings", async () => {
        const filename = "LiveSync/synthetic-settings.md";
        const activeUri = ConnectionStringParser.serialize({
            type: "couchdb",
            settings: {
                ...DEFAULT_SETTINGS,
                couchDB_URI: "https://active.synthetic.invalid",
            },
        });
        const inactiveUri = ConnectionStringParser.serialize({
            type: "couchdb",
            settings: {
                ...DEFAULT_SETTINGS,
                couchDB_URI: "https://inactive.synthetic.invalid",
            },
        });
        const currentSettings: ObsidianLiveSyncSettings = {
            ...structuredClone(DEFAULT_SETTINGS),
            remoteType: REMOTE_COUCHDB,
            settingSyncFile: filename,
            writeCredentialsForSettingSync: false,
            couchDB_USER: "synthetic-local-user",
            couchDB_PASSWORD: "synthetic-local-password",
            couchDB_CustomHeaders: "X-Couch-Local: synthetic-couch-header",
            acceptUnencryptedContent: true,
            jwtKey: "synthetic-local-jwt-key",
            jwtKid: "synthetic-local-kid",
            jwtSub: "synthetic-local-subject",
            passphrase: "synthetic-local-passphrase",
            idDerivationVersion: 1,
            idDerivationKey: "ab".repeat(32),
            activeConfigurationId: "couchdb-active",
            syncOnSave: false,
            remoteConfigurations: {
                "couchdb-active": {
                    id: "couchdb-active",
                    name: "Synthetic active profile",
                    uri: activeUri,
                    isEncrypted: false,
                },
                "couchdb-inactive": {
                    id: "couchdb-inactive",
                    name: "Synthetic inactive profile",
                    uri: inactiveUri,
                    isEncrypted: false,
                },
            },
        };
        const markdownSettings = {
            settingSyncFile: filename,
            writeCredentialsForSettingSync: false,
            syncOnSave: true,
        };
        const document = "Synthetic note\n````yaml:livesync-setting\n" + stringify(markdownSettings) + "\n````\n";
        const files = new Map([[filename, document]]);
        const storageAccess = {
            isExists: vi.fn(async (path: string) => files.has(path)),
            readFileText: vi.fn(async (path: string) => files.get(path) ?? ""),
        };
        let openApplyDialogue: ((anchor: HTMLAnchorElement) => void) | undefined;
        let applySettings: (() => void) | undefined;
        const askSelectStringDialogue = vi.fn(async () => "Apply settings");
        const applyExternalSettings = vi.fn(async (_settings: ObsidianLiveSyncSettings) => undefined);
        const module = Object.assign(Object.create(ModuleObsidianSettingsAsMarkdown.prototype), {
            core: {
                settings: currentSettings,
                storageAccess,
                confirm: {
                    askInPopup: vi.fn((_key: string, _text: string, callback: (anchor: HTMLAnchorElement) => void) => {
                        openApplyDialogue = callback;
                    }),
                    askSelectStringDialogue,
                },
                rebuilder: { scheduleRebuild: vi.fn(), scheduleFetch: vi.fn() },
                _services: {
                    setting: {
                        applyExternalSettings,
                        clearUsedPassphrase: vi.fn(),
                    },
                    appLifecycle: { performRestart: vi.fn() },
                },
            },
            _log: vi.fn(),
        }) as ModuleObsidianSettingsAsMarkdown;

        await module.checkAndApplySettingFromMarkdown(filename, false);
        expect(openApplyDialogue).toBeDefined();
        openApplyDialogue?.({
            set text(_value: string) {},
            addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
                applySettings = listener as () => void;
            },
        } as HTMLAnchorElement);
        applySettings?.();
        await vi.waitFor(() => expect(applyExternalSettings).toHaveBeenCalledOnce());

        const appliedSettings = applyExternalSettings.mock.calls[0]![0];
        expect(appliedSettings.syncOnSave).toBe(true);
        expect(appliedSettings.acceptUnencryptedContent).toBe(true);
        expect(appliedSettings.couchDB_USER).toBe(currentSettings.couchDB_USER);
        expect(appliedSettings.couchDB_PASSWORD).toBe(currentSettings.couchDB_PASSWORD);
        expect(appliedSettings.couchDB_CustomHeaders).toBe(currentSettings.couchDB_CustomHeaders);
        expect(appliedSettings.jwtKey).toBe(currentSettings.jwtKey);
        expect(appliedSettings.jwtKid).toBe(currentSettings.jwtKid);
        expect(appliedSettings.jwtSub).toBe(currentSettings.jwtSub);
        expect(appliedSettings.remoteConfigurations).toEqual(currentSettings.remoteConfigurations);
        expect(appliedSettings.activeConfigurationId).toBe(currentSettings.activeConfigurationId);
        expect(appliedSettings.idDerivationVersion).toBe(currentSettings.idDerivationVersion);
        expect(appliedSettings.idDerivationKey).toBe(currentSettings.idDerivationKey);
    });

    it("explains the plaintext receipt risk in the existing settings application dialogue", async () => {
        const filename = "LiveSync/plaintext-policy.md";
        const currentSettings = Object.assign(structuredClone(DEFAULT_SETTINGS), {
            encrypt: true,
            settingSyncFile: filename,
            acceptUnencryptedContent: false,
        });
        const markdownSettings = { encrypt: true, acceptUnencryptedContent: true };
        const document = "Synthetic note\n````yaml:livesync-setting\n" + stringify(markdownSettings) + "\n````\n";
        const files = new Map([[filename, document]]);
        const storageAccess = {
            isExists: vi.fn(async (path: string) => files.has(path)),
            readFileText: vi.fn(async (path: string) => files.get(path) ?? ""),
        };
        let openApplyDialogue: ((anchor: HTMLAnchorElement) => void) | undefined;
        let chooseApply: (() => void) | undefined;
        const askSelectStringDialogue = vi.fn(async (_message: string, _choices: string[]) => "Cancel");
        const module = Object.assign(Object.create(ModuleObsidianSettingsAsMarkdown.prototype), {
            core: {
                settings: currentSettings,
                storageAccess,
                confirm: {
                    askInPopup: vi.fn((_key: string, _text: string, callback: (anchor: HTMLAnchorElement) => void) => {
                        openApplyDialogue = callback;
                    }),
                    askSelectStringDialogue,
                },
            },
            _log: vi.fn(),
        }) as ModuleObsidianSettingsAsMarkdown;

        await module.checkAndApplySettingFromMarkdown(filename, false);
        openApplyDialogue?.({
            set text(_value: string) {},
            addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
                chooseApply = listener as () => void;
            },
        } as HTMLAnchorElement);
        chooseApply?.();

        await vi.waitFor(() => expect(askSelectStringDialogue).toHaveBeenCalledOnce());
        expect(askSelectStringDialogue.mock.calls[0]![0]).toContain(
            "Anyone with database write access can inject plaintext"
        );
        expect(askSelectStringDialogue.mock.calls[0]![0]).toContain(
            "Third-party tools can add content without the E2EE passphrase"
        );
    });
});
