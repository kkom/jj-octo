---
paths:
  - "**/*.{ts,tsx}"
---

# Effect

`effect` is the standard library here.

## Read Effect's own guide before writing Effect code

The installed `effect` package ships a guide for agents: `AGENTS.md` at its root, with runnable examples in `ai-docs/src/`. `effect_local.md` says where the package is installed. Depart from the guide only where it can't do the job, and say why beside the code.

That's because a reader who knows Effect already knows its idioms.

## Use the unstable `effect/*` modules

`effect/http`, `effect/cli` and the other unstable modules are in bounds. We accept the cost of their breaking changes.

## Fail a CLI invocation that can't be parsed with `CliError.UserError`

The CLI prints it as it prints an unknown flag.

## Prefix a module named after a global

That's because `String`, `Number`, `Array` or `Date` imported bare shadows the global for the whole file.

- ❌ `import { String } from "effect"`
- ✅ `import { String as EffectString } from "effect"`
