import { z } from "zod";
import { setRequestApiTransport } from "@/couchdb/fetch";
import { Notice, Plugin, TFile } from "@/deps";
import type { App } from "@/deps";
import { DEFAULT_KAGAMI_SETTINGS, parseSettings } from "@/domain/settings";
import type { KagamiSettings } from "@/domain/settings";
import { KAGAMI_SETUP_PROTOCOL, LEGACY_SETUP_PROTOCOL } from "@/domain/types";
import type { CouchDoc, SyncState } from "@/domain/types";
import { LocalDB } from "@/storage/local-db";
import { PouchDB } from "@/storage/pouchdb";
import { SyncEngine } from "@/sync/engine";
import { LogStore } from "@/sync/log-store";
import { openConflictModal } from "@/ui/conflict-modal";
import { KagamiSettingTab } from "@/ui/setting-tab";
import { runCopySetupUriFlow, runImportSetupUriFlow, runShowSetupQrFlow } from "@/ui/setup-modal";
import { LogPaneView, SyncGuardOverlay, VIEW_TYPE_KAGAMI_LOG, formatSyncStateLabel } from "@/ui/status-and-log";
import { obsidianRequestFetch } from "@/vault/request-url";
import { hydrateSecrets, persistSecrets } from "@/vault/secret-storage";
import { ObsidianVaultIO } from "@/vault/vault-io";

z.config({ jitless: true });

const DEVICE_ID_STORAGE_KEY = "kagami-device-id";
const deviceIdSchema = z.string().min(1);
const rawDataSchema = z.looseObject({}).nullable().optional().catch(undefined);

function getOrCreateDeviceId(app: App): string {
  try {
    const existing = deviceIdSchema.safeParse(app.loadLocalStorage(DEVICE_ID_STORAGE_KEY));
    if (existing.success) return existing.data;
    const created = crypto.randomUUID();
    app.saveLocalStorage(DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

export default class KagamiPlugin extends Plugin {
  private config: KagamiSettings = DEFAULT_KAGAMI_SETTINGS;
  private readonly logs = new LogStore();
  private db: LocalDB | undefined;
  private vaultIo: ObsidianVaultIO | undefined;
  private engine: SyncEngine | undefined;
  private statusBarEl: HTMLElement | undefined;
  private guardOverlay: SyncGuardOverlay | undefined;
  private settingTab: KagamiSettingTab | undefined;

  private get localDbName(): string {
    return `kagami-${this.app.vault.getName()}`;
  }

  private openLocalDb(): LocalDB {
    return new LocalDB(new PouchDB<CouchDoc>(this.localDbName, { adapter: "indexeddb" }));
  }

  private async recreateLocalDb(): Promise<LocalDB> {
    if (this.db !== undefined) await this.db.destroy();
    this.db = this.openLocalDb();
    return this.db;
  }

  private async loadStoredSettings(): Promise<KagamiSettings> {
    const raw: unknown = await this.loadData();
    return hydrateSecrets(this.app, parseSettings(rawDataSchema.parse(raw)));
  }

  private async persistSettings(next: KagamiSettings): Promise<void> {
    const toDisk = persistSecrets(this.app, next);
    await this.saveData(toDisk);
    this.config = next;
    this.vaultIo?.updateSettings(next);
    if (this.engine !== undefined) {
      await this.engine.applySettings(next);
      this.updateStatusBar(this.engine.currentState);
    }
  }

  private updateStatusBar(state: SyncState): void {
    if (this.statusBarEl === undefined) return;
    this.statusBarEl.setText(this.config.showStatusOnStatusbar ? formatSyncStateLabel(state) : "");
  }

  private async openLogPane(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_KAGAMI_LOG);
    const leaf = existing[0] ?? this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf(true);
    await leaf.setViewState({ type: VIEW_TYPE_KAGAMI_LOG, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  private async toggleLiveSync(): Promise<void> {
    const nextMode = this.config.syncMode === "live" ? "manual" : "live";
    await this.persistSettings({ ...this.config, syncMode: nextMode });
    new Notice(nextMode === "live" ? "Live sync enabled." : "Live sync disabled.");
  }

  private async toggleSuspended(): Promise<void> {
    const next = !this.config.suspended;
    await this.persistSettings({ ...this.config, suspended: next });
    new Notice(next ? "Sync paused." : "Sync resumed.");
  }

  private registerSyncCommands(): void {
    this.addCommand({
      id: "livesync-replicate",
      name: "Sync now",
      callback: () => {
        void this.engine?.syncNow();
      },
    });
    this.addCommand({
      id: "livesync-toggle",
      name: "Toggle live sync",
      callback: () => {
        void this.toggleLiveSync();
      },
    });
    this.addCommand({
      id: "livesync-suspendall",
      name: "Toggle all sync",
      callback: () => {
        void this.toggleSuspended();
      },
    });
    this.addCommand({
      id: "livesync-scan-files",
      name: "Scan vault and database",
      callback: () => {
        void this.engine?.scanVault();
      },
    });
    this.addCommand({
      id: "livesync-abortsync",
      name: "Abort synchronisation",
      callback: () => {
        void this.engine?.abortActiveSync();
      },
    });
  }

  private registerUtilityCommands(): void {
    this.addCommand({
      id: "livesync-copysetupuri",
      name: "Copy setup URI",
      checkCallback: (checking) => {
        if (!this.config.isConfigured) return false;
        if (!checking) void runCopySetupUriFlow(this.app, this.config);
        return true;
      },
    });
    this.addCommand({
      id: "livesync-setting-qr",
      name: "Show setup QR code",
      checkCallback: (checking) => {
        if (!this.config.isConfigured) return false;
        if (!checking) void runShowSetupQrFlow(this.app, this.config);
        return true;
      },
    });
    this.addCommand({
      id: "gc-v3",
      name: "Reclaim server space",
      checkCallback: (checking) => {
        if (!this.config.isConfigured) return false;
        if (!checking) void this.engine?.reclaimServerSpace();
        return true;
      },
    });
    this.addCommand({
      id: "show-sync-log",
      name: "Show log",
      callback: () => {
        void this.openLogPane();
      },
    });
  }

  private registerVaultAndLifecycleEvents(): void {
    this.registerEvent(
      this.app.vault.on("create", (file) => {
        if (file instanceof TFile) this.engine?.enqueueVaultEvent({ kind: "upsert", path: file.path });
      }),
    );
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file instanceof TFile) this.engine?.enqueueVaultEvent({ kind: "upsert", path: file.path });
      }),
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (file instanceof TFile) this.engine?.enqueueVaultEvent({ kind: "delete", path: file.path });
      }),
    );
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (file instanceof TFile) this.engine?.enqueueVaultEvent({ kind: "rename", oldPath, newPath: file.path });
      }),
    );

    this.registerDomEvent(activeDocument, "visibilitychange", () => {
      if (activeDocument.hidden) {
        void this.engine?.pauseForBackground();
      } else {
        void this.engine?.resumeFromBackground();
      }
    });

    const handleProtocol = (params: Record<string, string>) => {
      const encoded = params.settings;
      if (encoded === undefined || encoded.length === 0) return;
      void runImportSetupUriFlow(
        this.app,
        {
          onApplySettings: async (decoded, action) => {
            await this.applySetupSettings(decoded, action);
          },
        },
        `obsidian://${KAGAMI_SETUP_PROTOCOL}?settings=${encoded}`,
      );
    };
    this.registerObsidianProtocolHandler(KAGAMI_SETUP_PROTOCOL, handleProtocol);
    this.registerObsidianProtocolHandler(LEGACY_SETUP_PROTOCOL, handleProtocol);
  }

  private async applySetupSettings(next: KagamiSettings, action: "fetch" | "rebuild" | "none"): Promise<void> {
    await this.persistSettings(next);
    if (this.engine !== undefined && action === "fetch") {
      await this.engine.rebuild("pull", async () => await this.recreateLocalDb());
    } else if (this.engine !== undefined && action === "rebuild") {
      await this.engine.rebuild("push", async () => await this.recreateLocalDb());
    }
    this.settingTab?.update();
  }

  private createSettingTab(): KagamiSettingTab {
    return new KagamiSettingTab(this.app, this, {
      getSettings: () => this.config,
      saveSettingsPatch: async (patch) => {
        await this.persistSettings({ ...this.config, ...patch });
      },
      applySetupSettings: async (next, action) => {
        await this.applySetupSettings(next, action);
      },
      downloadAllFromServer: async () => {
        await this.engine?.rebuild("pull", async () => await this.recreateLocalDb());
      },
      overwriteServerWithVault: async () => {
        await this.engine?.rebuild("push", async () => await this.recreateLocalDb());
      },
      setServerLock: async (locked) => {
        await this.engine?.setServerLock(locked);
      },
      reclaimServerSpace: async () => {
        await this.engine?.reclaimServerSpace();
      },
      resetLocalDatabaseAndSettings: async () => {
        await this.recreateLocalDb();
        await this.persistSettings(DEFAULT_KAGAMI_SETTINGS);
      },
      openLogPane: async () => {
        await this.openLogPane();
      },
    });
  }

  override async onload(): Promise<void> {
    setRequestApiTransport(obsidianRequestFetch);
    this.config = await this.loadStoredSettings();
    const db = this.openLocalDb();
    const vaultIo = new ObsidianVaultIO(this.app, this.config);
    this.db = db;
    this.vaultIo = vaultIo;
    this.guardOverlay = new SyncGuardOverlay(this.app.workspace.containerEl, () => {
      this.engine?.syncGuard.bypass();
      void this.engine?.applySettings(this.config);
    });

    this.engine = new SyncEngine(
      {
        db,
        vault: vaultIo,
        logs: this.logs,
        deviceId: getOrCreateDeviceId(this.app),
        promptConflict: async (ctx) => await openConflictModal(this.app, ctx),
        onSyncGuardTripped: (paths) => {
          this.guardOverlay?.show(paths.length);
        },
        onStateChange: (state) => {
          this.updateStatusBar(state);
        },
        onNotice: (message) => {
          new Notice(message);
        },
        scheduleTimeout: (task, ms) => {
          const handle = window.setTimeout(task, ms);
          return () => {
            window.clearTimeout(handle);
          };
        },
        scheduleInterval: (task, ms) => {
          const handle = window.setInterval(task, ms);
          return () => {
            window.clearInterval(handle);
          };
        },
      },
      this.config,
    );

    this.statusBarEl = this.addStatusBarItem();
    this.addRibbonIcon("refresh-cw", "Sync now", () => {
      void this.engine?.syncNow();
    });
    this.registerView(VIEW_TYPE_KAGAMI_LOG, (leaf) => new LogPaneView(leaf, this.logs));

    this.settingTab = this.createSettingTab();
    this.addSettingTab(this.settingTab);
    this.registerSyncCommands();
    this.registerUtilityCommands();
    this.registerVaultAndLifecycleEvents();

    this.app.workspace.onLayoutReady(() => {
      void (async () => {
        await this.engine?.applySettings(this.config);
        if (this.config.isConfigured && !this.config.suspended) {
          await this.engine?.scanVault();
        }
      })();
    });
  }

  private async shutdown(): Promise<void> {
    await this.engine?.dispose();
    await this.db?.close();
  }

  override onunload(): void {
    setRequestApiTransport(undefined);
    this.guardOverlay?.hide();
    void this.shutdown();
  }
}
