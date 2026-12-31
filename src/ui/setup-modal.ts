import { Component, Modal, Notice, Setting } from "@/deps";
import type { App } from "@/deps";
import { checkCouchServerConfig, fixCouchServerConfig, isValidCouchUrl, testCouchConnection } from "@/couchdb/client";
import { decodeSetupUri, encodeSetupUri, renderSetupQrSvg } from "@/crypto/setup-uri";
import type { KagamiSettings } from "@/domain/settings";
import { attachPasswordToggle, confirmAction, promptInput, showCopyableCodeModal, showQrSvgModal } from "./dialogs";

export interface SetupWizardCallbacks {
  readonly onApplySettings: (settings: KagamiSettings, action: "fetch" | "rebuild" | "none") => Promise<void>;
}

interface SetupDraftState {
  uri: string;
  user: string;
  password: string;
  dbName: string;
  encrypt: boolean;
  passphrase: string;
  useRequestApi: boolean;
}

function renderSetupFormFields(container: HTMLElement, draft: SetupDraftState, lifetime: Component): void {
  new Setting(container).setName("CouchDB server URL").addText((t) =>
    t
      .setPlaceholder("https://couchdb.example.com")
      .setValue(draft.uri)
      .onChange((val) => {
        draft.uri = val.trim();
      }),
  );
  new Setting(container).setName("Username").addText((t) =>
    t.setValue(draft.user).onChange((val) => {
      draft.user = val;
    }),
  );
  new Setting(container).setName("Password").addText((t) => {
    t.inputEl.type = "password";
    t.setValue(draft.password).onChange((val) => {
      draft.password = val;
    });
    attachPasswordToggle(t.inputEl, "Password", lifetime);
  });
  new Setting(container).setName("Database name").addText((t) =>
    t
      .setPlaceholder("obsidian-notes")
      .setValue(draft.dbName)
      .onChange((val) => {
        draft.dbName = val.trim();
      }),
  );
  new Setting(container).setName("Use Obsidian request API").addToggle((t) =>
    t.setValue(draft.useRequestApi).onChange((val) => {
      draft.useRequestApi = val;
    }),
  );
  new Setting(container).setName("End-to-end encryption (HKDF)").addToggle((t) =>
    t.setValue(draft.encrypt).onChange((val) => {
      draft.encrypt = val;
    }),
  );
  new Setting(container).setName("Encryption passphrase").addText((t) => {
    t.inputEl.type = "password";
    t.setValue(draft.passphrase).onChange((val) => {
      draft.passphrase = val;
    });
    attachPasswordToggle(t.inputEl, "Encryption passphrase", lifetime);
  });
}

function applyDraftToSettings(initial: KagamiSettings, draft: SetupDraftState): KagamiSettings {
  return {
    ...initial,
    isConfigured: true,
    couchDB_URI: draft.uri,
    couchDB_USER: draft.user,
    couchDB_PASSWORD: draft.password,
    couchDB_DBNAME: draft.dbName,
    useRequestAPI: draft.useRequestApi,
    encrypt: draft.encrypt,
    passphrase: draft.passphrase,
  };
}

export function openCouchSetupModal(app: App, initial: KagamiSettings, callbacks: SetupWizardCallbacks): void {
  const modal = new Modal(app);
  const lifetime = new Component();
  lifetime.load();
  modal.setTitle("Set up CouchDB sync");

  const {
    couchDB_URI: uri,
    couchDB_USER: user,
    couchDB_PASSWORD: password,
    couchDB_DBNAME: dbName,
    encrypt,
    passphrase,
    useRequestAPI: useRequestApi,
  } = initial;
  const draft: SetupDraftState = { uri, user, password, dbName, encrypt, passphrase, useRequestApi };

  const statusEl = modal.contentEl.createEl("p", { cls: "kagami-status-note" });
  renderSetupFormFields(modal.contentEl, draft, lifetime);

  const actions = modal.contentEl.createDiv({ cls: "modal-button-container" });
  actions.createEl("button", { text: "Test connection", attr: { type: "button" } }).addEventListener("click", () => {
    void (async () => {
      statusEl.setText("Testing connection...");
      const res = await testCouchConnection(applyDraftToSettings(initial, draft), true);
      statusEl.setText(res.ok ? `Connected (${res.docCount} documents).` : `Failed: ${res.message}`);
    })();
  });

  actions
    .createEl("button", { text: "Save & sync", cls: "mod-cta", attr: { type: "button" } })
    .addEventListener("click", () => {
      void (async () => {
        if (!isValidCouchUrl(draft.uri) || draft.dbName.length === 0) {
          statusEl.setText("Enter a valid server URL and database name.");
          return;
        }
        if (draft.encrypt && draft.passphrase.length === 0) {
          statusEl.setText("Enter an encryption passphrase or disable encryption.");
          return;
        }
        await callbacks.onApplySettings(applyDraftToSettings(initial, draft), "none");
        modal.close();
      })();
    });

  modal.onClose = () => {
    lifetime.unload();
  };
  modal.open();
}

export async function runImportSetupUriFlow(
  app: App,
  callbacks: SetupWizardCallbacks,
  prefilledUri?: string,
): Promise<void> {
  const uri =
    prefilledUri ??
    (await promptInput(
      app,
      "Import setup URI",
      "Paste an obsidian://setupkagami or obsidian://setuplivesync URI.",
      "obsidian://setupkagami?settings=...",
    ));
  if (uri === undefined || uri.trim().length === 0) return;

  const passphrase = await promptInput(
    app,
    "Setup URI passphrase",
    "Enter the passphrase used to encrypt this Setup URI.",
    "",
    true,
  );
  if (passphrase === undefined) return;

  const decoded = await decodeSetupUri(uri, passphrase);
  const shouldFetch = await confirmAction(
    app,
    "Initial synchronisation",
    "Download everything from the server into this vault now? Cancel to keep local files and merge.",
    "Download from server",
  );
  await callbacks.onApplySettings(decoded, shouldFetch ? "fetch" : "none");
  new Notice("Setup URI applied.");
}

export async function runCopySetupUriFlow(app: App, settings: KagamiSettings): Promise<void> {
  const passphrase = await promptInput(
    app,
    "Encrypt setup URI",
    "Choose a passphrase to encrypt the exported Setup URI.",
    "",
    true,
  );
  if (passphrase === undefined) return;
  const encoded = await encodeSetupUri(settings, passphrase, "ephemeral");
  const until =
    encoded.usableUntil === null ? "No expiry." : `Valid until ${new Date(encoded.usableUntil).toLocaleString()}.`;
  showCopyableCodeModal(app, "Setup URI", `Keep this URI private. ${until}`, encoded.uri);
}

export async function runShowSetupQrFlow(app: App, settings: KagamiSettings): Promise<void> {
  const passphrase = await promptInput(
    app,
    "Encrypt QR code",
    "Choose a passphrase to encrypt the Setup URI encoded in this QR code.",
    "",
    true,
  );
  if (passphrase === undefined) return;
  const encoded = await encodeSetupUri(settings, passphrase, "ephemeral");
  const svg = renderSetupQrSvg(encoded.uri);
  showQrSvgModal(app, "Setup QR code", "Scan this QR code on another device to import your connection.", svg);
}

export async function runCheckAndFixServerConfig(app: App, settings: KagamiSettings): Promise<void> {
  const checks = await checkCouchServerConfig(settings);
  const failing = checks.filter((item) => !item.ok);
  if (failing.length === 0) {
    new Notice("All CouchDB server settings passed.");
    return;
  }
  const summary = failing.map((item) => item.message).join("\n");
  const fixable = failing.filter((item) => item.section !== "admin");
  if (fixable.length === 0) {
    new Notice(summary);
    return;
  }
  const shouldFix = await confirmAction(
    app,
    "Fix CouchDB server settings",
    `${summary}\n\nApply recommended CouchDB settings now?`,
    "Fix server settings",
  );
  if (!shouldFix) return;
  const fixed = await fixCouchServerConfig(settings, failing);
  new Notice(`Updated ${fixed} CouchDB setting(s).`);
}
