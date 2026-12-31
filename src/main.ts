import { Notice, Plugin, TFile } from "obsidian";
import type { App } from "obsidian";
import { z } from "zod";
import { SetupUri } from "@/crypto/setup-uri";
import { Settings } from "@/domain/settings";
import { LocalDb } from "@/storage/local-db";
import { Pouch } from "@/storage/pouchdb";
import { Log } from "@/sync/log";
import { Sync } from "@/sync/sync";
import { ConflictModal } from "@/ui/conflict-modal";
import { SettingTab } from "@/ui/setting-tab";
import { SetupModal } from "@/ui/setup-modal";
import { Status } from "@/ui/status";
import { RequestUrl } from "@/vault/request-url";
import { Secrets } from "@/vault/secrets";
import { Vault } from "@/vault/vault";

z.config({ jitless: true });

const DEVICE_ID_STORAGE_KEY = "kagami-device-id";
const DeviceId = z.string().min(1);

export default class KagamiPlugin extends Plugin {
  private current: Settings.Info = Settings.DEFAULT;
  private statusBar: HTMLElement | null = null;
  private readonly logs = new Log.Store();
  private readonly db = new LocalDb.Store(
    () => Pouch.open(`kagami-${this.app.vault.getName()}`, { adapter: "indexeddb" }),
    LocalDb.config(Settings.DEFAULT),
  );
  private readonly vault = new Vault.Obsidian(this.app, Settings.DEFAULT);
  private readonly guardOverlay = new Status.GuardOverlay(this.app.workspace.containerEl, () => {
    void this.engine.resumeAfterSyncGuard();
  });
  private readonly settingTab = new SettingTab.Tab(this);

  readonly engine = new Sync.Engine(
    {
      db: this.db,
      vault: this.vault,
      logs: this.logs,
      deviceId: deviceId(this.app),
      transport: RequestUrl.transport,
      promptConflict: async (context) => await ConflictModal.open(this.app, context),
      onSyncGuardTripped: (paths) => {
        this.guardOverlay.show(paths.length);
      },
      onStateChange: (state) => {
        this.renderStatus(state);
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
    Settings.DEFAULT,
  );

  get config(): Settings.Info {
    return this.current;
  }

  async updateSettings(next: Settings.Info): Promise<void> {
    await this.saveData(Secrets.persist(this.app, next));
    this.current = next;
    this.vault.configure(next);
    await this.engine.applySettings(next);
    this.renderStatus(this.engine.state);
  }

  async applySetup(next: Settings.Info, initialSync: "download" | "merge"): Promise<void> {
    await this.saveData(Secrets.persist(this.app, next));
    this.current = next;
    this.vault.configure(next);
    if (initialSync === "download") {
      this.engine.configure(next);
      const outcome = await this.engine.rebuild("pull");
      this.renderStatus(this.engine.state);
      this.settingTab.update();
      if (outcome.status === "failed") throw new Error(`Initial sync failed: ${outcome.error.message}`);
      if (outcome.status === "completed") await this.engine.applySettings(next);
    } else {
      await this.engine.applySettings(next);
      if (next.isConfigured && !next.suspended) await this.engine.scanVault();
    }
    this.renderStatus(this.engine.state);
    this.settingTab.update();
  }

  async resetLocalState(): Promise<void> {
    await this.db.reset();
    await this.updateSettings(Settings.DEFAULT);
  }

  async openLogPane(): Promise<void> {
    const workspace = this.app.workspace;
    const leaf =
      workspace.getLeavesOfType(Status.LOG_VIEW_TYPE)[0] ?? workspace.getRightLeaf(false) ?? workspace.getLeaf(true);
    await leaf.setViewState({ type: Status.LOG_VIEW_TYPE, active: true });
    await workspace.revealLeaf(leaf);
  }

  override async onload(): Promise<void> {
    this.current = Secrets.hydrate(this.app, Settings.Stored.parse(await this.loadData()));
    this.vault.configure(this.current);
    this.engine.configure(this.current);

    this.statusBar = this.addStatusBarItem();
    this.addRibbonIcon("refresh-cw", "Sync now", () => {
      void this.engine.syncNow();
    });
    this.registerView(Status.LOG_VIEW_TYPE, (leaf) => new Status.LogPane(leaf, this.logs));
    this.addSettingTab(this.settingTab);
    this.registerCommands();
    this.registerVaultEvents();
    this.registerSetupProtocol();

    this.app.workspace.onLayoutReady(() => {
      void this.start();
    });
  }

  override onunload(): void {
    this.guardOverlay.hide();
    void this.shutdown();
  }

  private async start(): Promise<void> {
    await this.engine.applySettings(this.current);
    if (this.current.isConfigured && !this.current.suspended) await this.engine.scanVault();
  }

  private async shutdown(): Promise<void> {
    await this.engine.dispose();
    await this.db.close();
  }

  private renderStatus(state: Sync.State): void {
    this.statusBar?.setText(this.current.showStatusOnStatusbar ? Status.label(state) : "");
  }

  private registerCommands(): void {
    const command = (id: string, name: string, run: () => Promise<void>) => {
      this.addCommand({
        id,
        name,
        callback: () => {
          void run();
        },
      });
    };
    const configuredCommand = (id: string, name: string, run: () => Promise<void>) => {
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          if (!this.current.isConfigured) return false;
          if (!checking) void run();
          return true;
        },
      });
    };
    command("livesync-replicate", "Sync now", async () => {
      await this.engine.syncNow();
    });
    command("livesync-toggle", "Toggle live sync", async () => {
      const syncMode = this.current.syncMode === "live" ? "manual" : "live";
      await this.updateSettings({ ...this.current, syncMode });
      new Notice(syncMode === "live" ? "Live sync enabled." : "Live sync disabled.");
    });
    command("livesync-suspendall", "Toggle all sync", async () => {
      const suspended = !this.current.suspended;
      await this.updateSettings({ ...this.current, suspended });
      new Notice(suspended ? "Sync paused." : "Sync resumed.");
    });
    command("livesync-scan-files", "Scan vault and database", async () => {
      await this.engine.scanVault();
    });
    command("livesync-abortsync", "Abort synchronisation", async () => {
      await this.engine.abortActiveSync();
    });
    configuredCommand("livesync-copysetupuri", "Copy setup URI", async () => {
      await SetupModal.copyUri(this.app, this.current);
    });
    configuredCommand("livesync-setting-qr", "Show setup QR code", async () => {
      await SetupModal.showQr(this.app, this.current);
    });
    configuredCommand("gc-v3", "Reclaim server space", async () => {
      await this.engine.reclaimServerSpace();
    });
    command("show-sync-log", "Show log", async () => {
      await this.openLogPane();
    });
  }

  private registerVaultEvents(): void {
    const vault = this.app.vault;
    this.registerEvent(
      vault.on("create", (file) => {
        if (file instanceof TFile) this.engine.enqueueVaultEvent({ kind: "upsert", path: file.path });
      }),
    );
    this.registerEvent(
      vault.on("modify", (file) => {
        if (file instanceof TFile) this.engine.enqueueVaultEvent({ kind: "upsert", path: file.path });
      }),
    );
    this.registerEvent(
      vault.on("delete", (file) => {
        if (file instanceof TFile) this.engine.enqueueVaultEvent({ kind: "delete", path: file.path });
      }),
    );
    this.registerEvent(
      vault.on("rename", (file, oldPath) => {
        if (file instanceof TFile) this.engine.enqueueVaultEvent({ kind: "rename", oldPath, newPath: file.path });
      }),
    );
    this.registerDomEvent(activeDocument, "visibilitychange", () => {
      if (activeDocument.hidden) void this.engine.pauseForBackground();
      else void this.engine.resumeFromBackground();
    });
  }

  private registerSetupProtocol(): void {
    const handle = (params: Record<string, string>) => {
      const encoded = params.settings;
      if (encoded === undefined || encoded.length === 0) return;
      void this.importProtocolPayload(encoded);
    };
    this.registerObsidianProtocolHandler(SetupUri.PROTOCOL, handle);
    this.registerObsidianProtocolHandler(SetupUri.LEGACY_PROTOCOL, handle);
  }

  private async importProtocolPayload(payload: string): Promise<void> {
    try {
      await SetupModal.importPayload(
        this.app,
        async (next, initialSync) => {
          await this.applySetup(next, initialSync);
        },
        payload,
      );
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "Failed to import setup URI.");
    }
  }
}

function deviceId(app: App): string {
  try {
    const existing = DeviceId.safeParse(app.loadLocalStorage(DEVICE_ID_STORAGE_KEY));
    if (existing.success) return existing.data;
    const created = crypto.randomUUID();
    app.saveLocalStorage(DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}
