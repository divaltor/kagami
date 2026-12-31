# kagami

A CouchDB-only Obsidian plug-in for synchronising Vaults across devices with
HKDF/v3 end-to-end encryption, derived from
[Self-hosted LiveSync](https://github.com/vrtmrz/obsidian-livesync).

## Install

- **Obsidian Community Plugins**: search for **Kagami** once listed.
- **BRAT**: add `divaltor/kagami` to track GitHub Releases automatically on
  desktop and mobile.
- **Manual**: download `main.js`, `manifest.json`, and `styles.css` from a
  GitHub Release into `<vault>/.obsidian/plugins/kagami/`, then enable **Kagami**
  in Obsidian.

## Use

Configure a CouchDB 3.x server with HTTPS and authentication, then enter its
connection details in Settings → Kagami (or import a Setup URI / QR code). Use
the same database and encryption passphrase on every device. Back up your Vault
before initial setup and disable other synchronisation tools for that Vault to
avoid competing writes.

## Develop

Use Bun 1.5.0 or later.

```sh
bun install --frozen-lockfile
bun run build
bun run check
bun run test:unit
```

`bun run build` produces a minified CommonJS `main.js`. `bun run buildDev`
builds once with an inline source map; `bun run dev` watches `src/`. Set
`PATHS_TEST_INSTALL` to plug-in directories separated by your system path
delimiter (`:` on Unix or `;` on Windows) to copy builds there.

`bun run check:compatibility` builds and checks ES2022 syntax and RegExp
features against the iOS 16.4 baseline.

`bun run test:integration` runs live CouchDB HTTP integration tests using
`hostname`, `username`, and `password` environment variables against a
disposable CouchDB instance.

## Licence

[MIT](LICENSE).
