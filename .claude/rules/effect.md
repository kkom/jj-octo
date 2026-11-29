---
paths:
  - "**/*.{ts,tsx}"
---

# Effect

`effect` is the standard library here.

## Read Effect's own guide before writing Effect code

Effect's guide for agents ships with the installed version: `node_modules/effect/AGENTS.md`, with runnable examples in `node_modules/effect/ai-docs/src/`. Depart from it only where it can't do the job, and say why beside the code. `scripts/effect-guide.test.ts` fails where a path under `node_modules` that a rule names in backticks is gone, such as after an upgrade.

That's because a reader who knows Effect already knows its idioms.

## Use the unstable `effect/*` modules

`effect/http`, `effect/cli` and the other unstable modules are in bounds. We accept the cost of their breaking changes.

## Fail a CLI invocation that can't be parsed with `CliError.UserError`

The CLI prints it as it prints an unknown flag.

## Prefix a module named after a global

That's because `String`, `Number`, `Array` or `Date` imported bare shadows the global for the whole file.

- ❌ `import { String } from "effect"`
- ✅ `import { String as EffectString } from "effect"`

## Write a test's body as an Effect with `itEffect`

bun's test runner can't run `@effect/vitest`. `itEffect` and `layer` from `src/testing/it-effect.ts` follow the `@effect/vitest` API that `node_modules/effect/ai-docs/src/09_testing/` shows. Use `TestClock.adjust` where the code sleeps. A test with no effect stays a plain `it`.

- ❌ `it("…", async () => { const failure = await Effect.runPromise(Effect.flip(program)); … })`
- ✅ `itEffect("…", () => Effect.gen(function* () { const failure = yield* Effect.flip(program); … }))`

## Provide a test's fixtures as layers

Define the tests in a `layer(fixture)` block, with a fixture from `src/testing/`. Unlike `@effect/vitest`'s, this `layer` builds the fixture for each test, so no two tests share state. For another directory, such as a workspace, provide the `Context` that `clientsIn` returns. Set up state that only some tests need inside those tests.

- ❌ `program.pipe(Effect.provide(fixtureLayer))` inside a test, which `strictEffectProvide` fails on
- ✅ `layer(gitHubThroughProxy)("cancelRun", (it) => { it("…", () => Effect.gen(function* () { const outcome = yield* callGitHub(…); … })) })`
