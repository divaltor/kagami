# Coding guidance

Keep work within the requested scope and preserve existing user changes.
kagami is a CouchDB-only Obsidian plug-in. Use British English in explanatory
prose; preserve exact interface labels, identifiers, and package names.

## Ownership

- `src/main.ts` is the plug-in entry point and composition root.
- `src/domain/` owns settings and CouchDB document schemas, `src/crypto/` the
  wire encryption and Setup URIs, `src/storage/` the local PouchDB store and
  chunking, `src/couchdb/` the remote server and replication, `src/sync/` the
  sync engine and conflicts, `src/vault/` the Obsidian vault adapters, and
  `src/ui/` the settings and dialogs. Only `src/main.ts`, `src/vault/`, and
  `src/ui/` import `obsidian`.
- Keep file properties, sizes, and paths in note documents, and file content in
  chunks.
- `scripts/` owns Bun build and repository validation tooling. `test/` owns
  shared fixtures, contracts, and real-Obsidian test tooling. Unit and
  integration tests also live beside the source they protect. Before writing,
  proposing, or modifying any test, read `test/AGENTS.md` and pass its
  admission gate.

## Modules

Follow opencode's module-as-namespace layout. Each module self-exports one
namespace after its imports, named once at the source after its file
(`export * as Settings from "@/domain/settings"` in `settings.ts`), and
declares its members without a prefix (`Info`, `parse`, `Store`). Consumers
import the namespace by name (`import { Settings } from "@/domain/settings"`)
and write `Settings.Info`, `LocalDb.Store`, `Sync.State`. Do not use
`export namespace` blocks: Obsidian's ESLint preset rejects them.

- Import every module under `src/` through the `@/` alias, never a relative
  `./` or `../` path. Lint enforces this.
- Name a stateful class by its role inside its module (`LocalDb.Store`,
  `Replication.Runner`, `Sync.Engine`). Give a schema and its inferred type
  the same name.
- Write one function for one job. Do not wrap a function in another that only
  forwards to it, and do not keep a forwarding object of callbacks where a
  class can be passed.
- Make every parameter and property required unless a caller truly omits it.
  Model absence as `T | null` and alternatives as discriminated unions, not
  optional fields or `T | undefined`.

## Parsing and libraries

Follow Alexis King's _"Parse, don't validate"_
(https://lexi-lambda.github.io/blog/2019/11/05/parse-don-t-validate/): parse
untrusted input once at the boundary into trusted domain types instead of
checking invariants and discarding the proof.

- Use `zod` (imported as `import { z } from "zod"` to satisfy
  `import/no-namespace`) for boundary parsing and codecs: `z.safeParse` for
  recoverable failures, `z.url` for URL and protocol validation, `z.codec` for
  bidirectional formats (such as Setup URIs and recovery codes), `z.looseObject`
  when unknown fields must survive (for example CouchDB documents or
  future-schema settings), and `z.object` when projecting approved fields.
- Do not write hand-rolled `try/catch` URL or URI-decoding validators (`new URL`
  / `URL.parse`, `decodeURI(Component)`, or manual `.protocol` checks), and do
  not introduce stateless utility/parser classes. Lint enforces both rules.
- Return the parsed value or a discriminated result rather than boolean/`void`
  validators followed by casts or repeated runtime checks. Keep core logic
  total on parsed types.
- Configure `z.config({ jitless: true })` at the plug-in entry point
  (`src/main.ts`) so Zod never probes `new Function()` under strict CSP.
- Prefer installed libraries and standard APIs (`zod`, `jose`, `URL`,
  `Headers`, `structuredClone`, `@noble/ciphers`) over hand-rolled parsers,
  JSON codecs, deep clones, JWT signing, or type-guard ladders.
- Keep custom logic only for repository-owned wire formats,
  compatibility/migration policy, advisory domain rules, or proven hot paths.

## Safety

Preserve user edits and revision ancestry separately from queue completion or
automatic merging. A visible conflict preserving both versions can be correct.
Do not recommend a reset or rebuild until the affected edits are verified in a
recoverable source. Never change a real Vault or shared database for testing
without explicit approval.

## Validation

Use Bun 1.5.0 or later and `bun install --frozen-lockfile`.

- Run `bun run check` for type checking, lint, formatting, Obsidian checks, and
  the production build.
- Run `bun run test:unit`; use `bun run test:unit:coverage` when coverage is needed.
- Run `bun run build` for production, `bun run build:dev` for a single development
  build, or `bun run dev` to watch `src/`.
- Format changed files with `bun fmt <paths>`.
- Run focused integration or real-Obsidian tests when the changed boundary
  requires them. Run `bun run test:integration` against a disposable CouchDB
  in Docker as `test/AGENTS.md` describes.

Keep `LICENSE`: the Obsidian repository checks require it.
