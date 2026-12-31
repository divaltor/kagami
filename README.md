# kagami

A self-hosted sync plug-in for Obsidian. Keep your Vaults in sync across devices
using CouchDB and end-to-end encryption. Derived from
[Self-hosted LiveSync](https://github.com/vrtmrz/obsidian-livesync).

## How it works

Configure a CouchDB 3.x server with HTTPS and authentication, then enter its
connection details in Settings → Kagami (or import a Setup URI / QR code). Use
the same database and encryption passphrase on every device.

Back up your Vault before initial setup and disable other synchronisation tools
for that Vault to avoid competing writes.

## Development

Use Bun 1.5.0 or later.

```sh
bun install --frozen-lockfile
bun run dev
bun run verify
```

## Licence

[MIT](LICENSE).
