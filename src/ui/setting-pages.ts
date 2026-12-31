import { Notice } from "@/deps";
import type { App } from "@/deps";
import type {
  SettingDefinitionControl,
  SettingDefinitionGroup,
  SettingDefinitionList,
  SettingDefinitionPage,
  SettingGroupItem,
} from "obsidian";
import { testCouchConnection } from "@/couchdb/client";
import { formatIdRecoveryCode, isValidIdKey } from "@/crypto/id-derivation";
import { joinIgnorePatterns, splitIgnorePatterns } from "@/domain/settings";
import type { KagamiSettings } from "@/domain/settings";
import { confirmAction, promptInput, showCopyableCodeModal } from "./dialogs";
import {
  openCouchSetupModal,
  runCheckAndFixServerConfig,
  runCopySetupUriFlow,
  runImportSetupUriFlow,
  runShowSetupQrFlow,
} from "./setup-modal";

export const SETTING_GROUP_CLS = "kagami-setting-group";

export interface SettingTabActions {
  readonly getSettings: () => KagamiSettings;
  readonly saveSettingsPatch: (patch: Partial<KagamiSettings>) => Promise<void>;
  readonly applySetupSettings: (settings: KagamiSettings, action: "fetch" | "rebuild" | "none") => Promise<void>;
  readonly downloadAllFromServer: () => Promise<void>;
  readonly overwriteServerWithVault: () => Promise<void>;
  readonly setServerLock: (locked: boolean) => Promise<void>;
  readonly reclaimServerSpace: () => Promise<void>;
  readonly resetLocalDatabaseAndSettings: () => Promise<void>;
  readonly openLogPane: () => Promise<void>;
}

export interface SettingBuilders {
  readonly app: App;
  readonly actions: SettingTabActions;
  readonly update: () => void;
  readonly run: (fn: () => Promise<void>) => void;
  readonly action: (name: string, fn: () => Promise<void>, desc?: string) => SettingGroupItem;
  readonly toggle: (name: string, key: string, visible?: () => boolean) => SettingDefinitionControl;
  readonly text: (name: string, key: string, multiline?: boolean) => SettingDefinitionControl;
  readonly number: (
    name: string,
    key: "periodicReplicationInterval" | "syncMaxSizeInMB" | "syncGuardMinimumFiles",
    visible?: () => boolean,
  ) => SettingDefinitionControl;
  readonly password: (name: string, key: "couchDB_PASSWORD" | "passphrase") => SettingGroupItem;
}

function buildCouchServerPage(b: SettingBuilders): SettingDefinitionPage {
  return {
    type: "page",
    name: "CouchDB server",
    displayValue: () => {
      const s = b.actions.getSettings();
      return `${s.couchDB_URI} / ${s.couchDB_DBNAME}`;
    },
    items: [
      {
        type: "group",
        cls: SETTING_GROUP_CLS,
        items: [
          b.text("Server URL", "couchDB_URI"),
          b.text("Username", "couchDB_USER"),
          b.password("Password", "couchDB_PASSWORD"),
          b.text("Database name", "couchDB_DBNAME"),
          b.toggle("Use Obsidian request API", "useRequestAPI"),
          b.text("Custom headers", "couchDB_CustomHeaders", true),
          b.action("Test connection", async () => {
            const res = await testCouchConnection(b.actions.getSettings(), false);
            new Notice(res.ok ? `Connected (${res.docCount} documents).` : `Connection failed: ${res.message}`);
          }),
          b.action("Check and fix server settings", async () => {
            await runCheckAndFixServerConfig(b.app, b.actions.getSettings());
          }),
        ],
      },
    ],
  };
}

function buildEncryptionPage(b: SettingBuilders): SettingDefinitionPage {
  return {
    type: "page",
    name: "End-to-end encryption",
    displayValue: () => (b.actions.getSettings().encrypt ? "Enabled" : "Off"),
    status: () => (b.actions.getSettings().encrypt ? null : "warning"),
    items: [
      {
        type: "group",
        cls: SETTING_GROUP_CLS,
        items: [
          b.toggle("Encrypt notes (HKDF)", "encrypt"),
          b.password("Passphrase", "passphrase"),
          b.toggle("Encrypt file names and metadata", "usePathObfuscation"),
          {
            ...b.action("View ID recovery code", async () => {
              showCopyableCodeModal(
                b.app,
                "ID recovery code",
                "Keep this code secret. Store it safely before replacing every device.",
                formatIdRecoveryCode(b.actions.getSettings().idDerivationKey),
              );
              await Promise.resolve();
            }),
            visible: () => isValidIdKey(b.actions.getSettings().idDerivationKey),
          },
        ],
      },
    ],
  };
}

function buildShareDeviceItem(b: SettingBuilders): SettingGroupItem {
  const copyUri = async () => {
    await runCopySetupUriFlow(b.app, b.actions.getSettings());
  };
  const showQr = async () => {
    await runShowSetupQrFlow(b.app, b.actions.getSettings());
  };
  return {
    name: "Add another device",
    render: (setting) => {
      setting.addButton((button) => {
        button.setButtonText("Copy setup URI").onClick(() => {
          b.run(copyUri);
        });
      });
      setting.addButton((button) => {
        button.setButtonText("Show QR code").onClick(() => {
          b.run(showQr);
        });
      });
    },
  };
}

export function buildConnectionGroup(b: SettingBuilders): SettingDefinitionGroup {
  if (!b.actions.getSettings().isConfigured) {
    return {
      type: "group",
      cls: SETTING_GROUP_CLS,
      heading: "Set up sync",
      items: [
        b.action("Set up CouchDB sync", async () => {
          openCouchSetupModal(b.app, b.actions.getSettings(), { onApplySettings: b.actions.applySetupSettings });
          await Promise.resolve();
        }),
        b.action("Connect with setup URI", async () => {
          await runImportSetupUriFlow(b.app, { onApplySettings: b.actions.applySetupSettings });
        }),
      ],
    };
  }
  return {
    type: "group",
    cls: SETTING_GROUP_CLS,
    heading: "Connection",
    items: [
      buildCouchServerPage(b),
      buildEncryptionPage(b),
      buildShareDeviceItem(b),
      b.action("Import setup URI", async () => {
        await runImportSetupUriFlow(b.app, { onApplySettings: b.actions.applySetupSettings });
      }),
    ],
  };
}

export function buildIgnoredFilesPage(b: SettingBuilders): SettingDefinitionPage {
  const patterns = splitIgnorePatterns(b.actions.getSettings().syncIgnoreRegEx);
  const list: SettingDefinitionList = {
    type: "list",
    cls: SETTING_GROUP_CLS,
    heading: "Ignored files",
    emptyState: "No ignored-file patterns.",
    items: patterns.map((_pattern, index) => ({
      name: `Pattern ${index + 1}`,
      control: {
        type: "text",
        key: `ignore:${index}`,
        validate: (value) => {
          let error: string | undefined;
          try {
            new RegExp(value, "u");
          } catch {
            error = "Enter a valid regular expression.";
          }
          return error;
        },
      },
    })),
    addItem: {
      name: "Add pattern",
      action: () => {
        b.run(async () => {
          const pattern = await promptInput(b.app, "Ignore files", "Regular expression");
          if (pattern === undefined || pattern.length === 0) return;
          new RegExp(pattern, "u");
          await b.actions.saveSettingsPatch({ syncIgnoreRegEx: joinIgnorePatterns([...patterns, pattern]) });
          b.update();
        });
      },
    },
    onDelete: (index) => {
      b.run(async () => {
        const next = patterns.filter((_val, idx) => idx !== index);
        await b.actions.saveSettingsPatch({ syncIgnoreRegEx: joinIgnorePatterns(next) });
        b.update();
      });
    },
  };
  return {
    type: "page",
    name: "Ignored files and size limit",
    items: [
      list,
      {
        type: "group",
        cls: SETTING_GROUP_CLS,
        items: [
          b.number("Max file size (MB)", "syncMaxSizeInMB"),
          b.toggle("Use ignore files", "useIgnoreFiles"),
          {
            ...b.text("Ignore file names", "ignoreFiles", true),
            visible: () => b.actions.getSettings().useIgnoreFiles,
          },
        ],
      },
    ],
  };
}

export function buildMaintenancePage(b: SettingBuilders): SettingDefinitionPage {
  const confirm = (name: string, message: string, fn: () => Promise<void>, destructive = false): SettingGroupItem =>
    b.action(name, async () => {
      if (await confirmAction(b.app, name, message, name, destructive)) await fn();
    });

  return {
    type: "page",
    name: "Maintenance and troubleshooting",
    items: [
      {
        type: "group",
        cls: SETTING_GROUP_CLS,
        heading: "Sync recovery",
        items: [
          confirm(
            "Download everything from server",
            "Back up unsynchronised files first. The local database will be rebuilt from the server.",
            b.actions.downloadAllFromServer,
          ),
          confirm(
            "Overwrite server with this vault",
            "This vault becomes authoritative and replaces the remote database. Back up first.",
            b.actions.overwriteServerWithVault,
            true,
          ),
          confirm("Lock server", "Pause other devices until the server is explicitly unlocked.", async () => {
            await b.actions.setServerLock(true);
          }),
          confirm("Unlock server", "Allow other devices to synchronise again.", async () => {
            await b.actions.setServerLock(false);
          }),
        ],
      },
      {
        type: "group",
        cls: SETTING_GROUP_CLS,
        heading: "Storage",
        items: [
          b.action(
            "Reclaim server space",
            b.actions.reclaimServerSpace,
            "Remove unreachable chunks and compact the remote database.",
          ),
          confirm(
            "Reset settings and local database",
            "Keep vault files and the remote database, discard local settings and database.",
            b.actions.resetLocalDatabaseAndSettings,
            true,
          ),
        ],
      },
      {
        type: "group",
        cls: SETTING_GROUP_CLS,
        heading: "Logs",
        items: [b.action("Show log", b.actions.openLogPane), b.toggle("Verbose logging", "showVerboseLog")],
      },
    ],
  };
}
