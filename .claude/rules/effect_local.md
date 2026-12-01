---
paths:
  - "**/*.{ts,tsx}"
---

# Effect in this repository

What `effect.md` asks, for this repository's own code.

## Read Effect's guide where bun installs it

The guide is `node_modules/effect/AGENTS.md`, with runnable examples in `node_modules/effect/ai-docs/src/`. `scripts/effect-guide.test.ts` fails where a path under `node_modules` that a rule names in backticks is gone, such as after an upgrade.

## Write a test's body as an Effect with `itEffect`

bun's test runner can't run `@effect/vitest`. `itEffect` and `layer` from `src/testing/it-effect.ts` follow the `@effect/vitest` API that `node_modules/effect/ai-docs/src/09_testing/` shows. Use `TestClock.adjust` where the code sleeps. A test with no effect stays a plain `it`.

- ❌ `it("…", async () => { const failure = await Effect.runPromise(Effect.flip(program)); … })`
- ✅ `itEffect("…", () => Effect.gen(function* () { const failure = yield* Effect.flip(program); … }))`

## Provide a test's fixtures as layers

Define the tests in a `layer(fixture)` block, with a fixture from `src/testing/`. Unlike `@effect/vitest`'s, this `layer` builds the fixture for each test, so no two tests share state. For another directory, such as a workspace, provide the `Context` that `clientsIn` returns. Set up state that only some tests need inside those tests.

- ❌ `program.pipe(Effect.provide(fixtureLayer))` inside a test, which `strictEffectProvide` fails on
- ✅ `layer(gitHubThroughProxy)("cancelRun", (it) => { it("…", () => Effect.gen(function* () { const outcome = yield* callGitHub(…); … })) })`
