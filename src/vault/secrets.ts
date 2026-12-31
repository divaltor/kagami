import type { App } from "obsidian";
import type { Settings } from "@/domain/settings";

export * as Secrets from "@/vault/secrets";

const PASSWORD_KEY = "livesync-couchdb-password";
const PASSPHRASE_KEY = "livesync-e2ee-passphrase";

export function hydrate(app: App, settings: Settings.Info): Settings.Info {
  const password = app.secretStorage.getSecret(PASSWORD_KEY);
  const passphrase = app.secretStorage.getSecret(PASSPHRASE_KEY);
  return {
    ...settings,
    couchDB_PASSWORD: password !== null && password.length > 0 ? password : settings.couchDB_PASSWORD,
    passphrase: passphrase !== null && passphrase.length > 0 ? passphrase : settings.passphrase,
  };
}

export function persist(app: App, settings: Settings.Info): Settings.Info {
  app.secretStorage.setSecret(PASSWORD_KEY, settings.couchDB_PASSWORD);
  app.secretStorage.setSecret(PASSPHRASE_KEY, settings.passphrase);
  return { ...settings, couchDB_PASSWORD: "", passphrase: "" };
}
