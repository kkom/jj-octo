import { Array as EffectArray, Effect, Result, Schema, String as EffectString } from "effect";

import { Jj, type JjFailed } from "../../../clients/jj";
import { formatJson } from "../../../json";
import type { BookmarkTarget } from "./bookmark-targets";

export class NotAStack extends Schema.TaggedError<NotAStack, { readonly brand: unique symbol }>()(
  "NotAStack",
  { message: Schema.String },
) {}

// Every stack's bottom change. A mutable change off the trunk's history, such as on a release
// branch, is in no stack.
export const STACK_ROOTS = "roots(mutable()) & children(::trunk())";

// The scratch change `jj new` and `jj commit` leave on top, or the one another workspace starts
// from.
export const SCRATCH = '(working_copies() & empty() & description(exact:""))';

// Every change connected to the revision through mutable changes. Stacks meet only at the
// immutable trunk, so this never enters another stack.
export const stackRevset = (revision: string): string =>
  `(reachable(${revision}, mutable()) & (${STACK_ROOTS})::) ~ ${SCRATCH}`;

// For an empty working copy, which the stack leaves out, this starts at the change below.
export const downstackRevset = (revision: string): string =>
  `::(${revision}) & (${stackRevset(revision)})`;

export const upstackRevset = (revision: string): string =>
  `(${revision})+:: & (${stackRevset(revision)})`;

// `none()` gives an empty list a valid revset, where an empty union fails.
export const anyOf = (revsets: readonly string[]): string =>
  EffectArray.join(["none()", ...revsets], " | ");

export const exactPattern = (name: string): string => `exact:${formatJson(name)}`;

// Selects none for a change with no visible commit, where its bare id fails.
export const changeRevset = (change: string): string => `change_id(${change})`;

export const bookmarkRevset = (bookmark: string): string => `bookmarks(${exactPattern(bookmark)})`;

export const lines = (output: string): readonly string[] =>
  EffectArray.filter(EffectString.split(output, "\n"), (line) => line !== "");

const decodeString = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.String));
const decodeStrings = Schema.decodeUnknownResult(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

// A template prints a bookmark name in quotes where a revset would need them, as around
// parentheses. So templates print names as JSON, which these two read back exactly.

/** A string a template printed with `json()` or `escape_json()`. */
export const parseString = (json: string): string => Result.getOrThrow(decodeString(json));

/** A list of strings a template printed with `json()`. */
export const parseStrings = (json: string): readonly string[] =>
  Result.getOrThrow(decodeStrings(json));

export interface ReadLogOptions {
  /** The operation to read the repository at, such as one `Jj.dryRun` returned. */
  readonly atOperation?: string;
  /** Skips the working-copy snapshot, so the read can run beside a jj command that takes one. */
  readonly ignoreWorkingCopy?: boolean;
}

export const readLog = (
  revset: string,
  template: string,
  { atOperation, ignoreWorkingCopy = false }: ReadLogOptions = {},
): Effect.Effect<string, JjFailed, Jj> =>
  Effect.gen(function* () {
    const jj = yield* Jj;
    return yield* jj.read([
      "log",
      ...(atOperation === undefined ? [] : ["--at-operation", atOperation]),
      ...(ignoreWorkingCopy ? ["--ignore-working-copy"] : []),
      "--no-graph",
      "--reversed",
      "-r",
      revset,
      "-T",
      template,
    ]);
  });

export const logLines = (
  revset: string,
  template: string,
  options?: ReadLogOptions,
): Effect.Effect<readonly string[], JjFailed, Jj> =>
  readLog(revset, template, options).pipe(Effect.map(lines));

export const changesIn = (revset: string): Effect.Effect<readonly string[], JjFailed, Jj> =>
  logLines(revset, String.raw`change_id.shortest(8) ++ " " ++ description.first_line() ++ "\n"`);

export const commitsAt = (
  revset: string,
  options?: ReadLogOptions,
): Effect.Effect<readonly string[], JjFailed, Jj> =>
  logLines(revset, String.raw`commit_id ++ "\n"`, options);

export const changeIdsAt = (
  revset: string,
  options?: ReadLogOptions,
): Effect.Effect<readonly string[], JjFailed, Jj> =>
  logLines(revset, String.raw`change_id ++ "\n"`, options);

export const bookmarksAt = (revset: string): Effect.Effect<readonly string[], JjFailed, Jj> =>
  Effect.gen(function* () {
    const jj = yield* Jj;
    // `jj bookmark list` also prints a bookmark's remote copy where it points elsewhere, as a
    // merged branch's does, so the template keeps only the local one.
    const template = String.raw`if(!remote, json(name) ++ "\n")`;
    const listed = yield* jj.read(["bookmark", "list", "-r", revset, "-T", template]);
    return EffectArray.map(lines(listed), (name) => parseString(name));
  });

export const CONFLICTED = "conflicted";

export interface StackChange {
  readonly bookmark: string;
  readonly changeId: string;
  readonly commitId: string;
  /** `jj git push` won't push a change with conflicts. */
  readonly conflict: boolean;
  readonly description: string;
  /** The short change id and the first line of the description. */
  readonly label: string;
}

export type Pushed = "changed since push" | "not pushed" | "pushed";

export const pushedState = (
  target: BookmarkTarget | undefined,
  { commitId }: StackChange,
): Pushed => {
  const onOrigin = target?.origin;
  if (onOrigin === undefined) {
    return "not pushed";
  }
  return onOrigin === commitId ? "pushed" : "changed since push";
};

export interface LoggedChange {
  /** Local bookmark names. */
  readonly bookmarks: readonly string[];
  readonly changeId: string;
  readonly commitId: string;
  readonly conflict: boolean;
  /** Those of `bookmarks` that point at several changes. */
  readonly conflictedBookmarks: readonly string[];
  readonly description: string;
  /** Whether another visible commit has its change id. */
  readonly divergent: boolean;
  /** The short change id and the first line of the description. */
  readonly label: string;
  readonly parents: readonly string[];
}

// One line per change. The names and the description are JSON, so a tab or newline in one can't
// split a field.
const CHANGE = String.raw`change_id.shortest(8) ++ "\t" ++ change_id ++ "\t" ++ commit_id ++ "\t" ++ parents.map(|p| p.commit_id()).join(",") ++ "\t" ++ conflict ++ "\t" ++ divergent ++ "\t" ++ json(local_bookmarks.map(|b| b.name())) ++ "\t" ++ json(local_bookmarks.filter(|b| b.conflict()).map(|b| b.name())) ++ "\t" ++ description.escape_json() ++ "\n"`;

export const loggedChanges = (
  revset: string,
  options?: ReadLogOptions,
): Effect.Effect<readonly LoggedChange[], JjFailed, Jj> =>
  logLines(revset, CHANGE, options).pipe(
    Effect.map((logged) =>
      EffectArray.map(logged, (line): LoggedChange => {
        const [
          shortId,
          changeId = "",
          commitId = "",
          parents = "",
          conflict,
          divergent,
          bookmarks = "[]",
          conflictedBookmarks = "[]",
          json = '""',
        ] = EffectString.split(line, "\t");
        const description = parseString(json);
        return {
          bookmarks: parseStrings(bookmarks),
          changeId,
          commitId,
          conflict: conflict === "true",
          conflictedBookmarks: parseStrings(conflictedBookmarks),
          description,
          divergent: divergent === "true",
          label: `${shortId} ${EffectArray.headNonEmpty(EffectString.split(description, "\n"))}`,
          parents: EffectString.split(parents, ","),
        };
      }),
    ),
  );
