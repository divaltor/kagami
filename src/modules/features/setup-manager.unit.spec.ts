import { beforeEach, describe, expect, it, vi } from "bun:test";
import { DEFAULT_SETTINGS, E2EEAlgorithms } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { SetupModalActions } from "./setup-wizard/modals/setup-modal";

vi.mock("@/modules/abstract-module", () => ({
  AbstractModule: class {
    constructor(readonly core: { settings: ObsidianLiveSyncSettings; services: unknown }) {}
    get services() {
      return this.core.services;
    }
    get settings() {
      return this.core.settings;
    }
    _log = vi.fn();
  },
}));
vi.mock("./setup-wizard/modals/setup-modal", () => ({ SetupModal: { ask: vi.fn() } }));
vi.mock("./setup-wizard/modals/setup-uri-modal", () => ({ SetupURIModal: { ask: vi.fn() } }));
vi.mock("./setup-wizard/modals/initialisation-confirm-modal", () => ({
  InitialisationConfirmModal: { choose: vi.fn() },
  confirmAction: vi.fn(),
}));
import { SetupManager, UserMode } from "./setup-manager";
import { SetupModal } from "./setup-wizard/modals/setup-modal";
import { SetupURIModal } from "./setup-wizard/modals/setup-uri-modal";
import { confirmAction, InitialisationConfirmModal } from "./setup-wizard/modals/initialisation-confirm-modal";

function fixture() {
  const settings = structuredClone(DEFAULT_SETTINGS);
  Object.assign(settings, {
    couchDB_URI: "https://sync.example",
    couchDB_DBNAME: "notes",
    couchDB_USER: "user",
    couchDB_PASSWORD: "password",
    passphrase: "a secure passphrase",
    remoteConfigurations: {},
    activeConfigurationId: "",
  });
  const setting = {
    context: { app: {} },
    adjustSettings: vi.fn(async (draft: ObsidianLiveSyncSettings) => draft),
    saveAcceptedSetupSettings: vi.fn(async (accepted: Partial<ObsidianLiveSyncSettings>) => {
      Object.assign(settings, accepted);
    }),
    setCouchDBPassword: vi.fn(),
    setE2EEPassphrase: vi.fn(),
  };
  const resource = {
    inspectPathIdentity: vi.fn(async () => ({ status: "empty" as const })),
    check: vi.fn(async () => ({ ok: true as const })),
    dispose: vi.fn(async () => {}),
  };
  const rebuilder = {
    scheduleFetch: vi.fn(async (prepare?: () => Promise<void>) => {
      await prepare?.();
      return true;
    }),
    scheduleRebuild: vi.fn(async (prepare?: () => Promise<void>) => {
      await prepare?.();
      return true;
    }),
  };
  const services = { setting, replicator: { createRemoteResource: vi.fn(async () => resource) } };
  const manager = new SetupManager({ settings, services, rebuilder } as unknown as ConstructorParameters<
    typeof SetupManager
  >[0]);
  return { manager, settings, setting, resource, rebuilder, services };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Native setup manager", () => {
  it("opens a single native connection form and closes safely on cancellation", async () => {
    const f = fixture();
    vi.mocked(SetupModal.ask).mockResolvedValue("cancelled");
    expect(await f.manager.startOnBoarding()).toBe(false);
    expect(SetupModal.ask).toHaveBeenCalledOnce();
    expect(f.setting.saveAcceptedSetupSettings).not.toHaveBeenCalled();
  });

  it("probes the proposed settings and disposes the connection without activating it", async () => {
    const f = fixture();
    vi.mocked(SetupModal.ask).mockImplementation(async (_app, _settings, actions: SetupModalActions) => {
      await actions.probe(f.settings);
      return "cancelled";
    });
    await f.manager.onConfigureManually(f.settings, UserMode.NewUser);
    expect(f.resource.check).toHaveBeenCalledWith({ createIfMissing: true, showResult: false });
    expect(f.resource.dispose).toHaveBeenCalledOnce();
    expect(f.setting.saveAcceptedSetupSettings).not.toHaveBeenCalled();
  });

  it("initialises an empty server with modern encryption defaults and reserves before saving", async () => {
    const f = fixture();
    expect(await f.manager.connectCouchDB(f.settings)).toBe(true);
    expect(f.resource.dispose).toHaveBeenCalledOnce();
    expect(InitialisationConfirmModal.choose).not.toHaveBeenCalled();
    expect(f.rebuilder.scheduleRebuild).toHaveBeenCalledOnce();
    expect(f.settings).toMatchObject({
      encrypt: true,
      E2EEAlgorithm: E2EEAlgorithms.V2,
      encryptInternalMetadata: true,
      usePathObfuscation: true,
      pathNormalizationVersion: 1,
      isConfigured: true,
      liveSync: true,
    });
    expect(f.settings.idDerivationKey).not.toBe("");
    expect(f.setting.setCouchDBPassword).toHaveBeenCalledWith("password");
    expect(f.setting.setE2EEPassphrase).toHaveBeenCalledWith("a secure passphrase");
  });

  it("does not save or enable settings when reserving initialisation fails", async () => {
    const f = fixture();
    f.rebuilder.scheduleRebuild.mockImplementationOnce(async () => false);
    expect(await f.manager.connectCouchDB(f.settings)).toBe(false);
    expect(f.setting.saveAcceptedSetupSettings).not.toHaveBeenCalled();
  });

  it.each(["fetch", "rebuild", "cancelled"] as const)("honours %s for a populated remote", async (choice) => {
    const f = fixture();
    f.resource.inspectPathIdentity.mockResolvedValueOnce({
      status: "configured",
      pathNormalizationVersion: 0,
    } as never);
    vi.mocked(InitialisationConfirmModal.choose).mockResolvedValueOnce(choice);
    expect(await f.manager.connectCouchDB(f.settings)).toBe(choice !== "cancelled");
    expect(f.rebuilder.scheduleFetch).toHaveBeenCalledTimes(choice === "fetch" ? 1 : 0);
    expect(f.rebuilder.scheduleRebuild).toHaveBeenCalledTimes(choice === "rebuild" ? 1 : 0);
    expect(f.setting.saveAcceptedSetupSettings).toHaveBeenCalledTimes(choice === "cancelled" ? 0 : 1);
  });

  it("imports a URI through native confirmation and schedules download only", async () => {
    const f = fixture();
    vi.mocked(SetupURIModal.ask).mockResolvedValueOnce({
      couchDB_URI: "https://other.example",
      couchDB_DBNAME: "notes",
    });
    vi.mocked(confirmAction).mockResolvedValueOnce(true);
    expect(await f.manager.onUseSetupURI(UserMode.Unknown, "obsidian://setuplivesync?settings=encoded")).toBe(true);
    expect(SetupURIModal.ask).toHaveBeenCalledWith(f.setting.context.app, "obsidian://setuplivesync?settings=encoded");
    expect(f.rebuilder.scheduleFetch).toHaveBeenCalledOnce();
    expect(f.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
  });

  it("keeps settings unchanged on cancelled URI import", async () => {
    const f = fixture();
    vi.mocked(SetupURIModal.ask).mockResolvedValueOnce("cancelled");
    expect(await f.manager.onUseSetupURI(UserMode.ExistingUser)).toBe(false);
    expect(f.rebuilder.scheduleFetch).not.toHaveBeenCalled();
  });

  it("does not save when choice validation fails", async () => {
    const f = fixture();
    const apply = vi.fn();
    vi.mocked(InitialisationConfirmModal.choose).mockResolvedValueOnce("fetch");
    expect(
      await f.manager.applySettingsWithInitialisationChoice({
        applySettings: apply,
        validateChoice: async () => false,
      }),
    ).toEqual({ result: "failed", mode: "fetch" });
    expect(apply).not.toHaveBeenCalled();
    expect(f.rebuilder.scheduleFetch).not.toHaveBeenCalled();
  });
});
