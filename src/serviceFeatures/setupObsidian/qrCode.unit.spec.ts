import { describe, expect, it, vi, afterEach } from "vitest";
import { EVENT_REQUEST_SHOW_SETUP_QR } from "@vrtmrz/livesync-commonlib/compat/events/coreEvents";
import { createServiceContext } from "@vrtmrz/livesync-commonlib/context";
import { encodeSetupSettingsAsQR, useSetupQRCodeFeature } from "./qrCode";
import { encodeQR, encodeSettingsToQRCodeData } from "@vrtmrz/livesync-commonlib/compat/API/processSetting";
import { copySetupURI } from "./setupUri";

vi.mock("./setupUri", () => ({ copySetupURI: vi.fn() }));

vi.mock("@vrtmrz/livesync-commonlib/compat/API/processSetting", () => {
    return {
        encodeQR: vi.fn(),
        encodeSettingsToQRCodeData: vi.fn(),
        OutputFormat: {
            SVG: "svg",
        },
    };
});

describe("setupObsidian/qrCode", () => {
    it("shows managed TURN settings and inactive profiles through the ordinary QR dialogue", async () => {
        const settings = {
            remoteConfigurations: {
                managed: { uri: "sls+couchdb://user:private-token@database.example/vault" },
            },
        };
        const confirmWithMessage = vi.fn();
        const translate = vi.fn(() => "qr-message");
        const host = {
            services: {
                API: { addLog: vi.fn() },
                context: createServiceContext({ translate }),
                setting: { currentSettings: () => settings },
                UI: { confirm: { confirmWithMessage } },
            },
        } as any;
        vi.mocked(encodeSettingsToQRCodeData).mockReturnValue("encoded-settings");
        vi.mocked(encodeQR).mockReturnValue("<svg/>");

        expect(await encodeSetupSettingsAsQR(host)).toBe("<svg/>");
        expect(encodeSettingsToQRCodeData).toHaveBeenCalledWith(settings);
        expect(translate).toHaveBeenCalledWith("Setup.QRCode", { qr_image: "<svg/>" });
        expect(confirmWithMessage).toHaveBeenCalledWith("Settings QR Code", "qr-message", ["OK"], "OK");
        expect(copySetupURI).not.toHaveBeenCalled();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.clearAllMocks();
    });

    it("encodeSetupSettingsAsQR should return empty string when QR generation fails", async () => {
        const confirmWithMessage = vi.fn();
        const host = {
            services: {
                context: createServiceContext(),
                setting: {
                    currentSettings: vi.fn(() => ({ any: "settings" })),
                },
                UI: {
                    confirm: {
                        confirmWithMessage,
                    },
                },
            },
        } as any;

        vi.mocked(encodeSettingsToQRCodeData).mockReturnValue("encoded-settings");
        vi.mocked(encodeQR).mockReturnValue("");

        const result = await encodeSetupSettingsAsQR(host);

        expect(result).toBe("");
        expect(confirmWithMessage).not.toHaveBeenCalled();
    });

    it("encodeSetupSettingsAsQR should show confirm dialog when QR is generated", async () => {
        const confirmWithMessage = vi.fn(() => true);
        const translate = vi.fn(() => "qr-message");
        const host = {
            services: {
                context: createServiceContext({ translate }),
                setting: {
                    currentSettings: vi.fn(() => ({ any: "settings" })),
                },
                UI: {
                    confirm: {
                        confirmWithMessage,
                    },
                },
            },
        } as any;

        vi.mocked(encodeSettingsToQRCodeData).mockReturnValue("encoded-settings");
        vi.mocked(encodeQR).mockReturnValue("<svg/>");

        const result = await encodeSetupSettingsAsQR(host);

        expect(result).toBe("<svg/>");
        expect(translate).toHaveBeenCalledWith("Setup.QRCode", { qr_image: "<svg/>" });
        expect(confirmWithMessage).toHaveBeenCalledWith("Settings QR Code", "qr-message", ["OK"], "OK");
    });

    it("useSetupQRCodeFeature should register onLoaded handler that wires command and event", async () => {
        const addHandler = vi.fn();
        const addCommand = vi.fn();
        const context = createServiceContext();
        const onEventSpy = vi.spyOn(context.events, "onEvent");

        const host = {
            services: {
                context,
                API: {
                    addCommand,
                },
                appLifecycle: {
                    onLoaded: {
                        addHandler,
                    },
                },
                setting: {
                    currentSettings: vi.fn(() => ({ any: "settings" })),
                },
                UI: {
                    confirm: {
                        confirmWithMessage: vi.fn(),
                    },
                },
            },
        } as any;

        useSetupQRCodeFeature(host);
        expect(addHandler).toHaveBeenCalledTimes(1);

        const loadedHandler = addHandler.mock.calls[0][0] as () => Promise<boolean>;
        await loadedHandler();

        expect(addCommand).toHaveBeenCalledWith(
            expect.objectContaining({
                id: "livesync-setting-qr",
                name: "Show settings as a QR code",
            })
        );
        expect(onEventSpy).toHaveBeenCalledWith(EVENT_REQUEST_SHOW_SETUP_QR, expect.any(Function));
    });

    it("separates the privacy warning from every aggregated QR page and preserves navigation", async () => {
        const confirmWithMessage = vi
            .fn()
            .mockResolvedValueOnce("Next")
            .mockResolvedValueOnce("Back")
            .mockResolvedValueOnce("Next")
            .mockResolvedValueOnce("Done");
        const host = {
            services: {
                setting: { currentSettings: () => ({}) },
                UI: { confirm: { confirmWithMessage } },
            },
        } as any;
        vi.mocked(encodeSettingsToQRCodeData).mockReturnValue("encoded-settings");
        vi.mocked(encodeQR).mockReturnValue({
            total: 2,
            parts: ["<svg>first</svg>", "<svg>second</svg>"],
        });

        expect(await encodeSetupSettingsAsQR(host)).toBe("<svg>first</svg>");
        expect(confirmWithMessage).toHaveBeenCalledTimes(4);
        for (const [index, page] of [1, 2, 1, 2].entries()) {
            const [title, message, buttons, defaultButton] = confirmWithMessage.mock.calls[index];
            expect(title).toBe("Settings QR Code (Aggregated)");
            expect(message).toContain(
                "\n\n> [!warning]\n> **Note: The QR code is not encrypted.** Keep it private while it is displayed on screen.\n\n"
            );
            expect(message).toContain(`Progress: ${page} / 2\n\n<svg>${page === 1 ? "first" : "second"}</svg>`);
            expect(buttons).toEqual(page === 1 ? ["Next", "Cancel"] : ["Back", "Done"]);
            expect(defaultButton).toBe(page === 1 ? "Next" : "Done");
        }
    });

    it("keeps the QR command out of the palette until setup is complete", async () => {
        const addHandler = vi.fn();
        const commands: Array<{
            id: string;
            checkCallback?: (checking: boolean) => boolean | void;
        }> = [];
        const settings = { isConfigured: false };
        const host = {
            services: {
                context: createServiceContext(),
                API: {
                    addCommand: vi.fn((command) => commands.push(command)),
                },
                appLifecycle: {
                    onLoaded: {
                        addHandler,
                    },
                },
                setting: {
                    currentSettings: vi.fn(() => settings),
                },
                UI: {
                    confirm: {
                        confirmWithMessage: vi.fn(),
                    },
                },
            },
        } as any;

        useSetupQRCodeFeature(host);
        const loadedHandler = addHandler.mock.calls[0][0] as () => Promise<boolean>;
        await loadedHandler();

        const command = commands.find((candidate) => candidate.id === "livesync-setting-qr")!;
        expect(command.checkCallback?.(true)).toBe(false);

        settings.isConfigured = true;
        expect(command.checkCallback?.(true)).toBe(true);
    });
});
