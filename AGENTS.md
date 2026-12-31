# Coding guidance

Keep work within the requested scope and preserve existing user changes.
kagami is a CouchDB-only Obsidian plug-in. Use British English in explanatory
prose; preserve exact interface labels, identifiers, and package names.

## Ownership

- `src/main.ts` is the plug-in entry point. `src/features/`,
  `src/service-features/`, `src/service-modules/`, and `src/modules/` own the
  plug-in features and host adapters.
- Keep `src/common/core/` independent of Obsidian. Keep file properties, sizes,
  and paths in Metadata, and file content in Chunks.
- `packages/livesync-commonlib/` is the in-repo CouchDB-only `@vrtmrz/livesync-commonlib`
  workspace package. Keep shared core, chunking, replication, and PouchDB logic
  there rather than duplicating it under `src/`.
- `scripts/` owns Bun build and repository validation tooling. `test/` owns
  shared fixtures, contracts, and real-Obsidian test tooling. Unit and
  integration tests also live beside the source they protect. Before writing,
  proposing, or modifying any test, read `test/AGENTS.md` and pass its
  admission gate.

## Safety

Preserve user edits and revision ancestry separately from queue completion or
automatic merging. A visible conflict preserving both versions can be correct.
Do not recommend a reset or rebuild until the affected edits are verified in a
recoverable source. Never change a real Vault or shared database for testing
without explicit approval.

## Validation

Use Bun 1.5.0 or later and `bun install --frozen-lockfile`.

- Run `bun run check` for type checking, lint, formatting, Obsidian checks, and
  production-bundle compatibility with iOS 16.4.
- Run `bun run test:unit`; use `bun run test:unit:coverage` when coverage is needed.
- Run `bun run build` for production, `bun run buildDev` for a single development
  build, or `bun run dev` to watch `src/`.
- Format changed files with `bun fmt <paths>`.
- Run focused integration or real-Obsidian tests when the changed boundary
  requires them. `bun run test:integration` expects an externally provisioned,
  disposable CouchDB server through `hostname`, `username`, and `password`.
  Do not start or administer containers implicitly.

Keep `LICENSE`: the Obsidian repository checks require it.
