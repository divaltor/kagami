import { Component, Modal, Notice, Setting } from "obsidian";
import type { App } from "obsidian";
import { CouchRemote } from "@/couchdb/remote";
import { ServerConfig } from "@/couchdb/server-config";
import { SetupUri } from "@/crypto/setup-uri";
import type { Settings } from "@/domain/settings";
import { RequestUrl } from "@/vault/request-url";
import { Dialogs } from "@/ui/dialogs";

export * as SetupModal from "@/ui/setup-modal";

export type Apply = (settings: Settings.Info, initialSync: "download" | "merge") => Promise<void>;

type Draft = Pick<
  Settings.Info,
  "couchDB_URI" | "couchDB_USER" | "couchDB_PASSWORD" | "couchDB_DBNAME" | "useRequestAPI" | "encrypt" | "passphrase"
>;

type SetupState =
  | { readonly status: "idle"; readonly message: string }
  | { readonly status: "testing"; readonly requestId: number }
  | { readonly status: "saving" }
  | { readonly status: "closed" };

export function openCouchSetup(app: App, initial: Settings.Info, apply: Apply): void {
  const modal = new Modal(app);
  const lifetime = new Component();
  lifetime.load();
  modal.setTitle("Set up CouchDB sync");
  modal.contentEl.addClass("kagami-settings");

  const draft: Draft = { ...initial };
  const settings = (): Settings.Info => ({ ...initial, ...draft, isConfigured: true });
  const statusEl = modal.contentEl.createEl("p", { cls: "kagami-status-note" });
  renderFields(modal.contentEl, draft, lifetime);

  const actions = modal.contentEl.createDiv({ cls: "modal-button-container" });
  const testBtn = actions.createEl("button", { text: "Test connection", attr: { type: "button" } });
  const saveBtn = actions.createEl("button", { text: "Save & sync", cls: "mod-cta", attr: { type: "button" } });
  let state: SetupState = { status: "idle", message: "" };
  let requests = 0;
  const transition = (next: SetupState): void => {
    if (state.status === "closed") return;
    state = next;
    render(next, statusEl, testBtn, saveBtn);
  };

  const test = async () => {
    requests += 1;
    const requestId = requests;
    transition({ status: "testing", requestId });
    const res = await new CouchRemote.Server(settings(), RequestUrl.transport).test({ create: true });
    if (state.status !== "testing" || state.requestId !== requestId) return;
    transition({
      status: "idle",
      message: res.ok ? `Connected (${res.docCount} documents).` : `Failed: ${res.message}`,
    });
  };
  const save = async () => {
    const invalid = validate(draft);
    if (invalid !== null) {
      transition({ status: "idle", message: invalid });
      return;
    }
    transition({ status: "saving" });
    try {
      await apply(settings(), "merge");
    } catch (error) {
      if (state.status !== "saving") return;
      transition({ status: "idle", message: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (state.status === "saving") modal.close();
  };
  testBtn.addEventListener("click", () => {
    if (state.status === "idle") void test();
  });
  saveBtn.addEventListener("click", () => {
    if (state.status === "idle") void save();
  });

  modal.onClose = () => {
    transition({ status: "closed" });
    lifetime.unload();
  };
  modal.open();
}

export async function importUri(app: App, apply: Apply): Promise<void> {
  const uri = await Dialogs.prompt(app, {
    title: "Import setup URI",
    description: "Paste an obsidian://setupkagami or obsidian://setuplivesync URI.",
    placeholder: "obsidian://setupkagami?settings=...",
    secret: false,
  });
  if (uri === null || uri.trim().length === 0) return;
  await finishImport(app, apply, async (passphrase) => await SetupUri.decode(uri, passphrase));
}

export async function importPayload(app: App, apply: Apply, payload: string): Promise<void> {
  await finishImport(app, apply, async (passphrase) => await SetupUri.decodePayload(payload, passphrase));
}

async function finishImport(
  app: App,
  apply: Apply,
  decode: (passphrase: string) => Promise<Settings.Info>,
): Promise<void> {
  const passphrase = await Dialogs.prompt(app, {
    title: "Setup URI passphrase",
    description: "Enter the passphrase used to encrypt this Setup URI.",
    placeholder: "",
    secret: true,
  });
  if (passphrase === null) return;
  const decoded = await decode(passphrase);
  const download = await Dialogs.confirm(app, {
    title: "Initial synchronisation",
    message: "Download everything from the server into this vault now? Cancel to keep local files and merge.",
    action: "Download from server",
    destructive: false,
  });
  await apply(decoded, download ? "download" : "merge");
  new Notice("Setup URI applied.");
}

export async function copyUri(app: App, settings: Settings.Info): Promise<void> {
  const encoded = await encodeWithPrompt(app, settings, "Encrypt setup URI", "the exported Setup URI");
  if (encoded === null) return;
  Dialogs.showCode(app, {
    title: "Setup URI",
    description: `Keep this URI private. Valid until ${new Date(encoded.usableUntil).toLocaleString()}.`,
    code: encoded.uri,
  });
}

export async function showQr(app: App, settings: Settings.Info): Promise<void> {
  const encoded = await encodeWithPrompt(app, settings, "Encrypt QR code", "the Setup URI encoded in this QR code");
  if (encoded === null) return;
  Dialogs.showQr(app, {
    title: "Setup QR code",
    description: "Scan this QR code on another device to import your connection.",
    svg: SetupUri.qrSvg(encoded.uri),
  });
}

export async function checkServer(app: App, settings: Settings.Info): Promise<void> {
  const server = new CouchRemote.Server(settings, RequestUrl.transport);
  const report = await ServerConfig.check(server);
  if (report.kind === "unreadable") {
    new Notice(report.message);
    return;
  }
  const failing = report.items.filter((item) => !item.ok);
  if (failing.length === 0) {
    new Notice("All CouchDB server settings passed.");
    return;
  }
  const summary = failing.map((item) => item.message).join("\n");
  const fix = await Dialogs.confirm(app, {
    title: "Fix CouchDB server settings",
    message: `${summary}\n\nApply recommended CouchDB settings now?`,
    action: "Fix server settings",
    destructive: false,
  });
  if (!fix) return;
  new Notice(`Updated ${await ServerConfig.fix(server, failing)} CouchDB setting(s).`);
}

async function encodeWithPrompt(
  app: App,
  settings: Settings.Info,
  title: string,
  subject: string,
): Promise<SetupUri.Encoded | null> {
  const passphrase = await Dialogs.prompt(app, {
    title,
    description: `Choose a passphrase to encrypt ${subject}.`,
    placeholder: "",
    secret: true,
  });
  return passphrase === null ? null : await SetupUri.encode(settings, passphrase);
}

function render(
  state: SetupState,
  statusEl: HTMLElement,
  testBtn: HTMLButtonElement,
  saveBtn: HTMLButtonElement,
): void {
  switch (state.status) {
    case "idle":
      statusEl.setText(state.message);
      testBtn.disabled = false;
      saveBtn.disabled = false;
      return;
    case "testing":
      statusEl.setText("Testing connection...");
      break;
    case "saving":
      statusEl.setText("Saving...");
      break;
    case "closed":
      break;
  }
  testBtn.disabled = true;
  saveBtn.disabled = true;
}

function validate(draft: Draft): string | null {
  if (!CouchRemote.isValidUrl(draft.couchDB_URI) || draft.couchDB_DBNAME.length === 0) {
    return "Enter a valid server URL and database name.";
  }
  if (draft.encrypt && draft.passphrase.length === 0) {
    return "Enter an encryption passphrase or disable encryption.";
  }
  return null;
}

function renderFields(container: HTMLElement, draft: Draft, lifetime: Component): void {
  const text = (name: string, key: "couchDB_URI" | "couchDB_USER" | "couchDB_DBNAME", placeholder: string) => {
    new Setting(container).setName(name).addText((input) =>
      input
        .setPlaceholder(placeholder)
        .setValue(draft[key])
        .onChange((value) => {
          draft[key] = key === "couchDB_USER" ? value : value.trim();
        }),
    );
  };
  const secret = (name: string, key: "couchDB_PASSWORD" | "passphrase") => {
    new Setting(container).setName(name).addText((input) => {
      input.inputEl.type = "password";
      input.setValue(draft[key]).onChange((value) => {
        draft[key] = value;
      });
      Dialogs.passwordToggle(input.inputEl, name, lifetime);
    });
  };
  const toggle = (name: string, key: "useRequestAPI" | "encrypt") => {
    new Setting(container).setName(name).addToggle((input) =>
      input.setValue(draft[key]).onChange((value) => {
        draft[key] = value;
      }),
    );
  };
  text("CouchDB server URL", "couchDB_URI", "https://couchdb.example.com");
  text("Username", "couchDB_USER", "");
  secret("Password", "couchDB_PASSWORD");
  text("Database name", "couchDB_DBNAME", "obsidian-notes");
  toggle("Use Obsidian request API", "useRequestAPI");
  toggle("End-to-end encryption (HKDF)", "encrypt");
  secret("Encryption passphrase", "passphrase");
}
