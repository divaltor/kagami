import { Notice } from "obsidian";
import type { SettingDefinitionGroup, SettingDefinitionList, SettingDefinitionPage, SettingGroupItem } from "obsidian";
import { CouchRemote } from "@/couchdb/remote";
import { IdDerivation } from "@/crypto/id-derivation";
import { Settings } from "@/domain/settings";
import { RequestUrl } from "@/vault/request-url";
import { Dialogs } from "@/ui/dialogs";
import type { SettingTab } from "@/ui/setting-tab";
import { SetupModal } from "@/ui/setup-modal";

export * as SettingPages from "@/ui/setting-pages";

export const GROUP_CLS = "kagami-setting-group";

export function connection(tab: SettingTab.Tab): SettingDefinitionGroup {
  const apply: SetupModal.Apply = async (settings, initialSync) => {
    await tab.plugin.applySetup(settings, initialSync);
  };
  if (!tab.settings.isConfigured) {
    return {
      type: "group",
      cls: GROUP_CLS,
      heading: "Set up sync",
      items: [
        tab.action("Set up CouchDB sync", async () => {
          SetupModal.openCouchSetup(tab.app, tab.settings, apply);
          await Promise.resolve();
        }),
        tab.action("Connect with setup URI", async () => {
          await SetupModal.importUri(tab.app, apply, null);
        }),
      ],
    };
  }
  return {
    type: "group",
    cls: GROUP_CLS,
    heading: "Connection",
    items: [
      couchServer(tab),
      encryption(tab),
      shareDevice(tab),
      tab.action("Import setup URI", async () => {
        await SetupModal.importUri(tab.app, apply, null);
      }),
    ],
  };
}

export function ignoredFiles(tab: SettingTab.Tab): SettingDefinitionPage {
  const patterns = Settings.ignorePatterns(tab.settings);
  const savePatterns = async (next: readonly string[]) => {
    await tab.plugin.updateSettings({ ...tab.settings, syncIgnoreRegEx: Settings.joinIgnorePatterns(next) });
    tab.update();
  };
  const list: SettingDefinitionList = {
    type: "list",
    cls: GROUP_CLS,
    heading: "Ignored files",
    emptyState: "No ignored-file patterns.",
    items: patterns.map((_pattern, index) => ({
      name: `Pattern ${index + 1}`,
      control: {
        type: "text",
        key: `ignore:${index}`,
        validate: (value) => (isValidRegExp(value) ? undefined : "Enter a valid regular expression."),
      },
    })),
    addItem: {
      name: "Add pattern",
      action: () => {
        tab.run(async () => {
          const pattern = await Dialogs.prompt(tab.app, {
            title: "Ignore files",
            description: "Regular expression",
            placeholder: "",
            secret: false,
          });
          if (pattern === null || pattern.length === 0) return;
          new RegExp(pattern, "u");
          await savePatterns([...patterns, pattern]);
        });
      },
    },
    onDelete: (index) => {
      tab.run(async () => {
        await savePatterns(patterns.filter((_pattern, candidate) => candidate !== index));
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
        cls: GROUP_CLS,
        items: [
          tab.number("Max file size (MB)", "syncMaxSizeInMB"),
          tab.toggle("Use ignore files", "useIgnoreFiles"),
          { ...tab.text("Ignore file names", "ignoreFiles", true), visible: () => tab.settings.useIgnoreFiles },
        ],
      },
    ],
  };
}

export function maintenance(tab: SettingTab.Tab): SettingDefinitionPage {
  return {
    type: "page",
    name: "Maintenance and troubleshooting",
    items: [
      recovery(tab),
      storage(tab),
      {
        type: "group",
        cls: GROUP_CLS,
        heading: "Logs",
        items: [
          tab.action("Show log", async () => {
            await tab.plugin.openLogPane();
          }),
          tab.toggle("Verbose logging", "showVerboseLog"),
        ],
      },
    ],
  };
}

function confirmed(
  tab: SettingTab.Tab,
  name: string,
  message: string,
  fn: () => Promise<void>,
  destructive = false,
): SettingGroupItem {
  return tab.action(name, async () => {
    if (await Dialogs.confirm(tab.app, { title: name, message, action: name, destructive })) await fn();
  });
}

function recovery(tab: SettingTab.Tab): SettingDefinitionGroup {
  const engine = tab.plugin.engine;
  return {
    type: "group",
    cls: GROUP_CLS,
    heading: "Sync recovery",
    items: [
      confirmed(
        tab,
        "Download everything from server",
        "Back up unsynchronised files first. The local database will be rebuilt from the server.",
        async () => {
          await engine.rebuild("pull");
        },
      ),
      confirmed(
        tab,
        "Overwrite server with this vault",
        "This vault becomes authoritative and replaces the remote database. Back up first.",
        async () => {
          await engine.rebuild("push");
        },
        true,
      ),
      confirmed(tab, "Lock server", "Pause other devices until the server is explicitly unlocked.", async () => {
        await engine.setServerLock(true);
      }),
      confirmed(tab, "Unlock server", "Allow other devices to synchronise again.", async () => {
        await engine.setServerLock(false);
      }),
    ],
  };
}

function storage(tab: SettingTab.Tab): SettingDefinitionGroup {
  const engine = tab.plugin.engine;
  return {
    type: "group",
    cls: GROUP_CLS,
    heading: "Storage",
    items: [
      tab.action(
        "Reclaim server space",
        async () => {
          await engine.reclaimServerSpace();
        },
        "Remove unreachable chunks and compact the remote database.",
      ),
      confirmed(
        tab,
        "Reset settings and local database",
        "Keep vault files and the remote database, discard local settings and database.",
        async () => {
          await tab.plugin.resetLocalState();
        },
        true,
      ),
    ],
  };
}

function couchServer(tab: SettingTab.Tab): SettingDefinitionPage {
  return {
    type: "page",
    name: "CouchDB server",
    displayValue: () => `${tab.settings.couchDB_URI} / ${tab.settings.couchDB_DBNAME}`,
    items: [
      {
        type: "group",
        cls: GROUP_CLS,
        items: [
          tab.text("Server URL", "couchDB_URI"),
          tab.text("Username", "couchDB_USER"),
          tab.password("Password", "couchDB_PASSWORD"),
          tab.text("Database name", "couchDB_DBNAME"),
          tab.toggle("Use Obsidian request API", "useRequestAPI"),
          tab.text("Custom headers", "couchDB_CustomHeaders", true),
          tab.action("Test connection", async () => {
            const res = await new CouchRemote.Server(tab.settings, RequestUrl.transport).test({ create: false });
            new Notice(res.ok ? `Connected (${res.docCount} documents).` : `Connection failed: ${res.message}`);
          }),
          tab.action("Check and fix server settings", async () => {
            await SetupModal.checkServer(tab.app, tab.settings);
          }),
        ],
      },
    ],
  };
}

function encryption(tab: SettingTab.Tab): SettingDefinitionPage {
  return {
    type: "page",
    name: "End-to-end encryption",
    displayValue: () => (tab.settings.encrypt ? "Enabled" : "Off"),
    status: () => (tab.settings.encrypt ? null : "warning"),
    items: [
      {
        type: "group",
        cls: GROUP_CLS,
        items: [
          tab.toggle("Encrypt notes (HKDF)", "encrypt"),
          tab.password("Passphrase", "passphrase"),
          tab.toggle("Encrypt file names and metadata", "usePathObfuscation"),
          {
            ...tab.action("View ID recovery code", async () => {
              Dialogs.showCode(tab.app, {
                title: "ID recovery code",
                description: "Keep this code secret. Store it safely before replacing every device.",
                code: IdDerivation.recoveryCode(tab.settings.idDerivationKey),
              });
              await Promise.resolve();
            }),
            visible: () => IdDerivation.isValidKey(tab.settings.idDerivationKey),
          },
        ],
      },
    ],
  };
}

function shareDevice(tab: SettingTab.Tab): SettingGroupItem {
  const copyUri = async () => {
    await SetupModal.copyUri(tab.app, tab.settings);
  };
  const showQr = async () => {
    await SetupModal.showQr(tab.app, tab.settings);
  };
  return {
    name: "Add another device",
    render: (setting) => {
      setting.addButton((button) => {
        button.setButtonText("Copy setup URI").onClick(() => {
          tab.run(copyUri);
        });
      });
      setting.addButton((button) => {
        button.setButtonText("Show QR code").onClick(() => {
          tab.run(showQr);
        });
      });
    },
  };
}

function isValidRegExp(value: string): boolean {
  try {
    new RegExp(value, "u");
    return true;
  } catch {
    return false;
  }
}
