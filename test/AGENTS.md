# Testing

These rules govern writing, editing, auditing, and rewriting tests in `kagami`.
Treat the test suite by its outcomes across 4 measurable properties:
**behavioural**, **isolated**, **deterministic**, and **fast**.

## Non-negotiable admission gate

**Do not write, propose, or generate a test before this gate passes.** First state:

> Our product must `<observable behaviour>` because `<business rule, user risk, security boundary, data-loss risk, or regression in our code>`.

A test is allowed only when all 4 conditions are true:

1. The behaviour is a repository-owned decision or invariant, including application wiring that delivers a product guarantee, not a dependency's internal behaviour.
2. Failure would break a user workflow, violate a product rule, cross a security boundary, lose or corrupt data, or reproduce a real bug.
3. Replacing the underlying library with an equivalent would leave the test valuable.
4. A plausible incorrect implementation of the relevant product rule makes the test fail.

Otherwise use the library's tests, TypeScript types, documentation, a focused manual check, or lint. Coverage, branch count, complexity, and changed code do not justify a test.

Do not test dependency internals (such as `@vrtmrz/livesync-commonlib`, PouchDB, or Obsidian runtime primitives), library validation, encryption mechanics owned upstream, framework propagation or dependency injection, pass-through wrappers, trivial constant or label tables, or configured mock returns unless they protect a separately stated product rule.

## Testing pyramid and file boundaries

Prefer a testing pyramid over a trophy: push logic and wiring verification to fast unit tests at the base, and reserve higher layers for real boundaries. Every test declares its pyramid level in its file name, and that level limits what it may touch:

| Pattern                 | Runner                      | Allowed boundary                                                                                           |
| ----------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `*.unit.spec.ts`        | `bun run test:unit`         | Native `bun test`. Fast, pure logic, and deterministic wiring. No real CouchDB, network, or Obsidian host. |
| `*.integration.spec.ts` | `bun run test:integration`  | Real CouchDB and PouchDB replication, storage, and conflict boundaries.                                    |
| `test/e2e-obsidian/`    | `bun run test:e2e-runner`   | Critical real-Obsidian user journeys (boot-up, vault reflection, RedFlag, settings, restart continuity).   |

Import test primitives from `"bun:test"`. Run single files directly with `bun test <file>` for fast local feedback loops.

Give each contract 1 primary test owner at the cheapest useful boundary. A second layer is justified only when it protects a distinct failure mode that the cheaper layer cannot catch. Extend existing parametrised cases (`it.each`) instead of duplicating scenarios or setup.

## Harness rules and banned patterns

Enforce speed and determinism through tooling (`oxlint.config.ts` and `@interfere/landmines/testing`) rather than prose alone. When a test violates a harness rule, fix the test or the seam rather than disabling the rule.

| Banned pattern                                                        | Why it hurts                                                                                     | Required replacement                                                                                   |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Real timers or sleeps (`setTimeout`, `delay`, `sleep`)                | Slows the suite and turns timing races into intermittent flakes.                                 | Use `vi.useFakeTimers()` or await a deterministic promise or signal emitted by the operation.          |
| Reading the real clock (`Date.now()`, `new Date()`)                   | Passes today and fails at midnight, year end, leap day, DST transitions, or in another timezone. | Inject a clock or fixed timestamp, or freeze time with `vi.setSystemTime(...)`.                        |
| Unsignalled polling (`vi.waitFor`, `expect.poll`)                     | Polls a deadline and hides what the test is actually waiting for.                                | Await the returned promise, flush microtasks deterministically, or await an explicit lifecycle signal. |
| Custom timeouts and retries (`{ timeout: ... }`, `retry`)             | Masks slow code and hides flaky tests instead of fixing them.                                    | Fix the slow or non-deterministic cause.                                                               |
| Private internals and test-only selectors (`obj["_field"]`, test IDs) | Couples tests to implementation details instead of user-visible outcomes.                        | Assert observable state, persisted store output, or rendered text, roles, and labels.                  |

## Changing existing tests

- A failing test is evidence to investigate, not an expectation to update automatically.
- Change expected outcomes only when the product requirement changes or the old expectation is demonstrably wrong. State which applies and why; the implementation's new output is not justification.
- Refactors preserve behaviour assertions. Fixture or setup changes may be necessary, but must not weaken the tested guarantee.

## Auditing existing tests

- Inspect the complete test, its production owner and callers, overlapping coverage, and relevant Git history before judging its value.
- Before deletion, record the test's name and location, the failure it can actually detect, and the stronger remaining proof — or why the contract no longer needs coverage. Name the risk and the focused validation command. Uncertainty means investigate, not delete.
- Static or slow tests are not inherently low-value. Retain independent checks of contracts that pass the admission gate, including source inspection when it is the cheapest guard and survives identifier-only refactoring.
- Treat data-loss, conflict-resolution, revision-provenance, and recovery contracts conservatively. Do not remove a regression guard without proving it is either unreachable after structural code removal or strictly superseded by a stronger check.
- Investigate retained tests that fail on the baseline as possible product bugs; do not delete them to make checks pass.
- Remove obsolete test-only seams and dead paths only after checking non-test callers. Keep each audit focused on 1 coherent production owner; optimise for confidence, not deletion count.

## Consolidating or rewriting a test file

Do not rewrite a test file purely for style. Rewrite or consolidate only when a file has become slow, flaky, heavily mock-coupled, or bloated from iterative additions. Follow this 4-step procedure:

1. List every distinct observable behaviour the existing file actually tests.
2. Filter that list through the admission gate, dropping dependency tests, tautologies, dead retirement guards, and duplicates.
3. Rewrite the retained behaviours cleanly at the cheapest pyramid level using deterministic signals, fake clocks, and minimal fixtures.
4. Measure before and after (test count, duration, and verification that plausible wrong implementations still fail) to confirm no real regression protection was lost.

## Authoring rules

- Before implementation, choose how to verify the required behaviour. Reuse sufficient existing coverage; apply the admission gate before adding tests.
- Test observable behaviour, not internal calls, internal ordering, or intermediate values. Assert ordering only when it is observable behaviour, such as acknowledging work only after durable persistence.
- Every test names the product rule or bug class it protects. Every bug fix includes a regression test when the admission gate passes; otherwise record the focused verification used.
- Identify plausible wrong implementations and choose inputs that distinguish them from the required behaviour, including both sides of a boundary where relevant. Prove the test fails for the identified mistake; otherwise rewrite or delete it.
- For behaviour changes or bug fixes needing new coverage, write the smallest distinguishing test before implementation. Confirm it fails for the intended behavioural reason, not setup errors, then passes after the change.
- Do not introduce production exports, flags, wrappers, or injection hooks solely for tests; exercise the real boundary instead.
- Use minimal fixtures instead of opaque shared helpers. Keep tests isolated, deterministic, order-independent, and free of shared mutable state.
- Mocks and fixtures must not supply the decisions, ordering, or persisted state the production owner should produce. Assert persistence against the store the path actually writes. Negative cases must fail through the intended guard, not an unrelated rejection.
- Assert specific values derived independently from the product rule, not computed by copying the implementation under test. Parametrise with `it.each` instead of loops or conditionals inside a test body.
- Use snapshots only for formats this repository owns.
- Keep the suite fast and non-flaky. Delete tests that stop earning their maintenance cost; fix seams rather than escalating mocks.
