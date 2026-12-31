# Testing rules

Before writing, proposing, or changing any test in kagami (under `src/` or `test/`), pass this gate and follow these rules.

## Non-negotiable admission gate

**Do not write, propose, or generate a test before this gate passes.** First state:

> Our product must `<observable behaviour>` because `<business rule, user risk, security boundary, data-loss risk, or regression in our code>`.

A test is allowed only when all 4 conditions hold:

1. The behaviour is a repository-owned decision or invariant, including application wiring that delivers a product guarantee, not a dependency's internal behaviour.
2. Failure would break a user workflow, violate a product rule, cross a security boundary, lose or corrupt data, or reproduce a real bug.
3. Replacing the underlying library with an equivalent would leave the test valuable.
4. A plausible incorrect implementation of the relevant product rule makes the test fail.

Otherwise rely on types, lint, library tests, or a focused manual check. Coverage percentage, branch count, complexity, and changed lines do not justify a test.

Do not test library validation, encryption primitives, framework propagation or DI, runtime primitives, pass-throughs, or configured mock returns unless they protect a separately stated product rule.

## Test pyramid and filename boundaries

Optimise every test for 4 measurable properties: **behavioural, isolated, deterministic, and fast**. Keep _"Not too many"_—prefer a pyramid where each contract has 1 primary owner at the cheapest useful boundary:

- `*.unit.spec.ts`: pure owned logic and narrow boundaries. No real network, no unnecessary DOM, millisecond-fast.
- `*.integration.spec.ts`: real collaborators (such as real in-memory `PouchDB` handles via `pouchdb-adapter-memory`) with only external boundaries (like remote HTTP CouchDB) substituted unless explicitly running live-CouchDB integration tests. Every handle must be closed and destroyed in `finally`.
- `test/e2e-obsidian/`: reserved strictly for critical user journeys in real Obsidian.

## Running CouchDB integration tests

Run `*.integration.spec.ts` against a throwaway CouchDB in Docker, the same
image and credentials CI uses, whenever a change touches `src/couchdb/`,
`src/crypto/`, replication, or the wire format. Start the Docker daemon first if
`docker info` cannot reach it (in an orb:
`amp orb service start dockerd --command 'sudo dockerd'`).

```sh
docker run -d --rm --name kagami-couchdb-it -p 5984:5984 \
  -e COUCHDB_USER=kagami_ci -e COUCHDB_PASSWORD=kagami_ci_password couchdb:3.5.0
until curl -sf http://localhost:5984/_up; do sleep 1; done
hostname=http://localhost:5984/ username=kagami_ci password=kagami_ci_password \
  bun run test:integration
docker stop kagami-couchdb-it
```

Never point these tests at a real or shared CouchDB.

Before adding coverage at another layer, name the missing failure mode and why existing tests cannot catch it.

## Determinism and pit-of-success rules

- **No real timers or sleeps.** Never use `setTimeout` delays or arbitrary waits; inject fake clocks or resolve explicit promises/signals.
- **No uninjected wall-clock reads.** Do not depend on live `Date.now()`, `new Date()`, or host timezone/DST/year-end state for time-sensitive assertions—inject a fixed timestamp or fake clock.
- **No polling `waitFor` loops or inflated timeouts.** Await the observable completion promise or event directly. A test that needs a longer timeout is hiding a slow or flaky root cause—fix the cause.
- **No leaked listeners, handles, timers, or global state.** Close and destroy every PouchDB database, unsubscribe every event listener, and abort every `AbortController` in `finally`. Tests must be isolated and order-independent.
- **Query UI by accessible role, label, or visible text**—never brittle internal CSS classes or test IDs.
- **No production test-only seams.** Do not add production exports, flags, wrappers, or injection hooks solely for tests; exercise the real boundary instead.

## Behavioural and mutation-resistant assertions

- Test observable behaviour, not internal calls, internal call order, or intermediate values. Assert ordering only when ordering is itself an observable guarantee (such as advancing a checkpoint or acknowledging work only after durable persistence).
- Mocks and fixtures must not supply the decisions, ordering, or persisted state the production owner should produce. Assert persistence against the real store the path writes. Negative cases must fail through the intended guard, not an unrelated rejection.
- Identify plausible wrong implementations and choose inputs that distinguish them from the required behaviour, including both sides of a boundary (for example, `127_999` vs `128_000` bytes). Prove a new test fails for the intended behavioural reason before/without the fix.
- Assert specific values derived independently from the product rule, not recomputed with the implementation under test.
- Parametrise (`it.each`) instead of writing loops or conditionals inside a test body.
- Name every test as a clear behavioural sentence describing the rule and condition (for example, `refuses merge write when a newer unseen revision arrives before save`).
- Use snapshots only for formats owned by this repository.

## Changing, auditing, and rewriting tests

- **A failing test is evidence to investigate, not an expectation to update automatically.** Change an expected outcome only when the product requirement changed or the old expectation is demonstrably wrong—state which applies and why.
- Refactors preserve behaviour assertions; fixture updates must never weaken the tested guarantee.
- Before deleting any test, record its name and location, the failure it can actually detect, and the stronger remaining proof (or why the contract no longer needs coverage).
- Treat slow, bloated, or stale test suites as disposable once their covered behaviours are documented: rewrite from the behavioural specification into faster, deterministic, mutation-resistant tests rather than keeping dead weight.
