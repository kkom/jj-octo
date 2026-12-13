import { String as EffectString } from "effect";

// A last paragraph whose lines are each `Key: value`, or continue the line above with an indent, as
// git reads trailers. The lazy message stops at the last blank line, since trailer lines hold none.
const trailersAtEnd =
  /^(?<message>[\s\S]*?\S)\n[ \t]*\n(?<trailers>(?:[A-Za-z0-9-]+: .*(?:\n[ \t]+\S.*)*\n?)+)$/u;

/** Splits off a description's trailers, which stay in the change and out of its pull request. */
export const splitTrailers = (
  description: string,
): { readonly message: string; readonly trailers: string } => {
  const text = EffectString.trimEnd(description);
  const groups = trailersAtEnd.exec(text)?.groups;
  return { message: groups?.["message"] ?? text, trailers: groups?.["trailers"] ?? "" };
};

export const appendTrailers = (message: string, trailers: string): string =>
  trailers === "" ? message : `${message}\n\n${trailers}`;
