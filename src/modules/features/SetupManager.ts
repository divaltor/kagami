import {
  E2EEAlgorithms,
  LOG_LEVEL_NOTICE,
  REMOTE_COUCHDB,
  PREFERRED_SETTING_CLOUDANT,
  PREFERRED_SETTING_SELF_HOSTED,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { EncryptionSettings, ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { deriveIdKey, ID_DERIVATION_VERSION } from "@vrtmrz/livesync-commonlib/settings";
import { decodeQRCodeSettingsInput } from "@vrtmrz/livesync-commonlib/setup-uri";
import { isCloudantURI } from "@vrtmrz/livesync-commonlib/compat/pouchdb/utils_couchdb";
import { REMOTE_RESOURCE_KINDS } from "@vrtmrz/livesync-commonlib/replication";
import { AbstractModule } from "@/modules/AbstractModule";
import type { ObsidianServiceContext } from "@/modules/services/ObsidianServiceContext";
import type { ObsidianSettingService } from "@/modules/services/ObsidianSettingService";
import { createNewVaultSettings } from "@/common/core/settings/newVaultSettings";
import { withOwnedRemoteResource } from "@/common/core/replication/ownedRemoteResource";
import { SetupModal } from "./SetupWizard/modals/SetupModal";
import { SetupURIModal } from "./SetupWizard/modals/SetupURIModal";
import { confirmAction, InitialisationConfirmModal } from "./SetupWizard/modals/InitialisationConfirmModal";
import { probeCouchDBConnection } from "./SetupWizard/connection/couchDBConnectionProbe";
import { normaliseSetupImport } from "./SetupWizard/setupSettings";
import { prepareWizardSettings } from "./SetupWizard/setupConfirmation";
import { updateSingleCouchDBConnection } from "./SetupWizard/manualRemoteSettings";

export enum UserMode {
  NewUser = "new-user",
  ExistingUser = "existing-user",
  Unknown = "unknown",
}

type SetupInitialisationMode = "fetch" | "rebuild";
export type SettingsInitialisationApplicationResult =
  | { result: "scheduled"; mode: SetupInitialisationMode }
  | { result: "cancelled" }
  | { result: "failed"; mode: SetupInitialisationMode };
export type ApplySettingsWithInitialisationChoiceOptions = {
  applySettings: () => Promise<void>;
  validateChoice?: (mode: SetupInitialisationMode) => Promise<boolean>;
};

export class SetupManager extends AbstractModule {
  get app() {
    return (this.services.setting.context as ObsidianServiceContext).app;
  }

  async applySettingsWithInitialisationChoice({
    applySettings,
    validateChoice = () => Promise.resolve(true),
  }: ApplySettingsWithInitialisationChoiceOptions): Promise<SettingsInitialisationApplicationResult> {
    const mode = await InitialisationConfirmModal.choose(this.app);
    if (mode === "cancelled") return { result: "cancelled" };
    if (!(await validateChoice(mode))) return { result: "failed", mode };
    const scheduled = await this.scheduleInitialisation(mode, applySettings);
    return { result: scheduled ? "scheduled" : "failed", mode };
  }

  private scheduleInitialisation(mode: SetupInitialisationMode, prepare: () => Promise<void>): Promise<boolean> {
    return mode === "fetch" ? this.core.rebuilder.scheduleFetch(prepare) : this.core.rebuilder.scheduleRebuild(prepare);
  }

  async startOnBoarding(): Promise<boolean> {
    return this.onConfigureManually(
      this.settings.isConfigured ? this.settings : createNewVaultSettings(),
      UserMode.Unknown,
    );
  }

  async onOnboard(mode: UserMode): Promise<boolean> {
    return this.onConfigureManually(mode === UserMode.NewUser ? createNewVaultSettings() : this.settings, mode);
  }

  async onConfigureManually(settings: ObsidianLiveSyncSettings, _mode: UserMode): Promise<boolean> {
    const result = await SetupModal.ask(this.app, settings, {
      probe: async (draft) => {
        const probe = await this.services.replicator.createRemoteResource(REMOTE_RESOURCE_KINDS.CONNECTION, {
          ...draft,
          remoteType: REMOTE_COUCHDB,
        });
        if (!probe) throw new Error("CouchDB connection testing is unavailable.");
        const result = await probeCouchDBConnection(probe, true);
        if (!result.ok) throw new Error("Could not connect. Check the server URL, credentials, and database name.");
      },
      connect: (draft, signal) => this.connectCouchDB(draft, signal),
      importURI: () => this.onUseSetupURI(UserMode.ExistingUser),
    });
    return result === true;
  }

  async onCouchDBManualSetup(
    mode: UserMode,
    settings: ObsidianLiveSyncSettings,
    _activate = true,
    encryption?: EncryptionSettings,
  ): Promise<boolean> {
    return this.onConfigureManually({ ...settings, ...encryption }, mode);
  }

  async onSelectServer(
    settings: ObsidianLiveSyncSettings,
    mode: UserMode,
    encryption?: EncryptionSettings,
  ): Promise<boolean> {
    return this.onCouchDBManualSetup(mode, settings, true, encryption);
  }

  async onlyE2EEConfiguration(mode: UserMode, settings: ObsidianLiveSyncSettings): Promise<boolean> {
    return this.onConfigureManually(settings, mode);
  }

  async connectCouchDB(draft: ObsidianLiveSyncSettings, signal?: AbortSignal): Promise<boolean> {
    draft = { ...draft, remoteType: REMOTE_COUCHDB };
    const resource = await this.services.replicator.createRemoteResource(REMOTE_RESOURCE_KINDS.CONNECTION, draft);
    if (!resource) throw new Error("The server contents could not be inspected.");
    const identity = await withOwnedRemoteResource(resource, async (probe) => {
      if (!probe.inspectPathIdentity) throw new Error("The server contents could not be inspected.");
      return probe.inspectPathIdentity();
    });
    signal?.throwIfAborted();
    if (identity.status === "empty") {
      const defaults = isCloudantURI(draft.couchDB_URI) ? PREFERRED_SETTING_CLOUDANT : PREFERRED_SETTING_SELF_HOSTED;
      const encrypted = Boolean(draft.passphrase);
      const settings: ObsidianLiveSyncSettings = {
        ...draft,
        ...defaults,
        // Connection fields and secrets belong to the accepted form, not the preset.
        couchDB_URI: draft.couchDB_URI,
        couchDB_USER: draft.couchDB_USER,
        couchDB_PASSWORD: draft.couchDB_PASSWORD,
        couchDB_DBNAME: draft.couchDB_DBNAME,
        couchDB_CustomHeaders: draft.couchDB_CustomHeaders,
        useRequestAPI: draft.useRequestAPI,
        passphrase: draft.passphrase,
        encrypt: encrypted,
        E2EEAlgorithm: E2EEAlgorithms.V2,
        usePathObfuscation: encrypted,
        encryptInternalMetadata: encrypted,
        idDerivationKey: encrypted ? await deriveIdKey(crypto.randomUUID()) : "",
        idDerivationVersion: encrypted ? ID_DERIVATION_VERSION : 0,
        pathNormalizationVersion: 1,
        liveSync: true,
        periodicReplication: false,
        remoteConfigurations: {},
        activeConfigurationId: "",
      };
      signal?.throwIfAborted();
      return this.scheduleInitialisation("rebuild", () => this.saveSetup(settings));
    }
    draft.pathNormalizationVersion = identity.pathNormalizationVersion;
    const mode = await InitialisationConfirmModal.choose(this.app);
    if (mode === "cancelled") return false;
    signal?.throwIfAborted();
    return this.scheduleInitialisation(mode, () => this.saveSetup(draft));
  }

  private async saveSetup(input: Partial<ObsidianLiveSyncSettings>): Promise<void> {
    const prepared = await prepareWizardSettings(this.settings, input, false, true, (draft) =>
      this.services.setting.adjustSettings(draft),
    );
    const connection = updateSingleCouchDBConnection(prepared.preview);
    Object.assign(prepared.accepted, connection);
    await this.services.setting.saveAcceptedSetupSettings({ ...prepared.accepted, isConfigured: true });
    const setting = this.services.setting as ObsidianSettingService<ObsidianServiceContext>;
    setting.setCouchDBPassword(this.settings.couchDB_PASSWORD);
    setting.setE2EEPassphrase(this.settings.passphrase);
  }

  async onUseSetupURI(_mode: UserMode, setupURI = ""): Promise<boolean> {
    const input = await SetupURIModal.ask(this.app, setupURI);
    if (input === "cancelled") return false;
    return this.confirmImportedSettings(input);
  }

  private async confirmImportedSettings(input: Partial<ObsidianLiveSyncSettings>): Promise<boolean> {
    let accepted: Partial<ObsidianLiveSyncSettings>;
    try {
      accepted = await normaliseSetupImport(input, this.settings.remoteConfigurations, (draft) =>
        this.services.setting.adjustSettings(draft),
      );
    } catch {
      this._log(
        "The setup URI contains invalid or unsupported settings. Settings have not been applied.",
        LOG_LEVEL_NOTICE,
      );
      return false;
    }
    if (
      !(await confirmAction(
        this.app,
        "Download from server",
        "Back up unsynchronised files first. This will connect to the imported server and reconstruct this device's local database using Fast Setup.",
        "Download from server",
      ))
    )
      return false;
    return this.scheduleInitialisation("fetch", () => this.saveSetup(accepted));
  }

  async onConfirmApplySettingsFromWizard(
    input: Partial<ObsidianLiveSyncSettings>,
    _mode: UserMode,
    _activate = true,
    imported = false,
  ): Promise<boolean> {
    if (imported) return this.confirmImportedSettings(input);
    const result = await this.applySettingsWithInitialisationChoice({ applySettings: () => this.saveSetup(input) });
    return result.result === "scheduled";
  }

  async onPromptQRCodeInstruction(): Promise<boolean> {
    this._log("Scan the setup QR code with your device camera, then open its Obsidian link.", LOG_LEVEL_NOTICE);
    return false;
  }

  async decodeQR(qr: string): Promise<boolean> {
    let settings: Partial<ObsidianLiveSyncSettings>;
    try {
      settings = decodeQRCodeSettingsInput(qr);
    } catch {
      this._log("The QR configuration could not be decoded.", LOG_LEVEL_NOTICE);
      return false;
    }
    return this.confirmImportedSettings(settings);
  }
}
