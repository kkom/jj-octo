---
paths:
  - "**/*.{ts,tsx}"
---

# Matching a discriminated union

## Branch with `Match` and `Match.exhaustive`

That's because `Match.exhaustive` makes an unhandled variant a compile error, where an `if` chain or a `switch` `default` gives it another branch's result.

- ❌ A `switch` whose `default` returns 0 for `line` and `point`
- ✅ Every variant named, with `Match.whenOr` for those that share a result:

```ts
return Match.value(shape).pipe(
  Match.when({ kind: "circle" }, (circle) => Math.PI * circle.radius ** 2),
  Match.when({ kind: "rectangle" }, (rectangle) => rectangle.width * rectangle.height),
  Match.whenOr({ kind: "line" }, { kind: "point" }, () => 0),
  Match.exhaustive,
);
```

## Build a matcher once where it runs for each item

Where a function runs for each token, node, instruction, or row, build its matcher once. Use `Match.type` to match the argument itself. Use `Match.fn` to match a value read from the arguments, or where a case also reads another argument. Where the cases close over one call's state, build the matcher once in that call, outside its loop.

That's because `Match.value` builds every case's predicate again on each call, which can take many times longer than running the case.

- ❌ `const readNode = (node: Node) => Match.value(node).pipe(…)`, called for each node of a parsed statement
- ✅ `const readNode = Match.type<Node>().pipe(…)`
- ✅ `Match.fn`, whose cases get the matched value and then every argument:

```ts
const readNode = Match.fn((node: Node, _depth: number) => node).pipe(
  Match.when({ kind: "group" }, (group, _node, depth) => readNodes(group.nodes, depth + 1)),
  Match.when({ kind: "word" }, (word) => [word.text]),
  Match.exhaustive,
);
```

## Use `Match.orElse` only for open input

Use it for open-ended input, such as a string from the network.

That's because the compiler must check our own unions when they grow.
