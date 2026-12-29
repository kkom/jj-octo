import { describe, expect, it } from "bun:test";

import { symbolOf } from "./quoting";

describe("symbolOf", () => {
  it.each([
    { name: "claude/a-b.c", symbol: "claude/a-b.c" },
    { name: "a-(python)", symbol: '"a-(python)"' },
    { name: "a-", symbol: '"a-"' },
    { name: 'a"b', symbol: String.raw`"a\"b"` },
  ])("writes $name as $symbol", ({ name, symbol }) => {
    expect(symbolOf(name)).toBe(symbol);
  });
});
