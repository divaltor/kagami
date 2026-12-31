import type { App } from "@/deps";
import type { KagamiSettings } from "@/domain/settings";

const PASSWORD_SECRET_KEY = "livesync-couchdb-password";
const PASSPHRASE_SECRET_KEY = "livesync-e2ee-passphrase";

export function hydrateSecrets(app: App, settings: KagamiSettings): KagamiSettings {
  const store = app.secretStorage;
  const storedPassword = store.getSecret(PASSWORD_SECRET_KEY);
  const storedPassphrase = store.getSecret(PASSPHRASE_SECRET_KEY);
  return {
    ...settings,
    couchDB_PASSWORD: storedPassword !== null && storedPassword.length > 0 ? storedPassword : settings.couchDB_PASSWORD,
    passphrase: storedPassphrase !== null && storedPassphrase.length > 0 ? storedPassphrase : settings.passphrase,
  };
}

export function persistSecrets(app: App, settings: KagamiSettings): KagamiSettings {
  const store = app.secretStorage;
  store.setSecret(PASSWORD_SECRET_KEY, settings.couchDB_PASSWORD);
  store.setSecret(PASSPHRASE_SECRET_KEY, settings.passphrase);
  return {
    ...settings,
    couchDB_PASSWORD: "",
    passphrase: "",
  };
}
