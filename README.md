# kagami

A CouchDB-only Obsidian plug-in for synchronising Vaults across devices, derived
from [Self-hosted LiveSync](https://github.com/vrtmrz/obsidian-livesync).

## Use

Configure a CouchDB server with HTTPS and credentials, then enter its connection
details in the plug-in settings. Use the same database on each device. Back up
your Vault before initial setup, and disable other synchronisation tools for
that Vault to avoid competing writes.

To install a local build, copy `main.js`, `manifest.json`, and `styles.css` into
your Vault's `.obsidian/plugins/<manifest-id>/` directory, then enable the plug-in
in Obsidian.

## Develop

Use Bun 1.5.0 or later.

```sh
bun install --frozen-lockfile
bun run build
bun run check
bun run test:unit
```

`bun run build` produces a minified CommonJS `main.js`. `bun run buildDev`
builds once with an inline source map; `bun run dev` watches `src/`.
Set `PATHS_TEST_INSTALL` in `.env` to existing plug-in directories separated by
your system path delimiter (`:` on Unix or `;` on Windows) to copy builds there.
Test installs receive a timestamped manifest version.

`bun run check:compatibility` builds and checks ES2022 syntax and RegExp features
against the iOS 16.4 baseline. This is a syntax check, not a browser API test.

`bun run test:integration` requires a separately provisioned, disposable CouchDB
server and `hostname`, `username`, and `password` environment values. These tests
create and delete their own test databases. No container lifecycle is managed by
this repository.

Source is in `src/`, build and validation scripts are in `scripts/`, and shared
test helpers and fixtures are in `test/`. Shared synchronisation contracts belong
to the pinned `@vrtmrz/livesync-commonlib` package.

## Licence

[MIT](LICENSE).
