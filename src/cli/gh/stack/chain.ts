import {
  Array as EffectArray,
  Effect,
  Option,
  Record as EffectRecord,
  String as EffectString,
} from "effect";
import { CommandLine } from "effect/process";

import type { Jj, JjFailed } from "../../../clients/jj";
import {
  commitsAt,
  downstackRevset,
  type LoggedChange,
  loggedChanges,
  logLines,
  NotAStack,
  SCRATCH,
  type StackChange,
  stackRevset,
} from "./changes";

// Reads a stack's changes and checks they form a chain.

const notAStack = (message: string, changes: readonly string[] = []) =>
  Effect.fail(NotAStack.make({ message: EffectArray.join([message, ...changes], "\n") }));

const labels = (changes: readonly { readonly label: string }[]): readonly string[] =>
  EffectArray.map(changes, ({ label }) => label);

// Each read here follows one that snapshotted the working copy.
const AFTER_SNAPSHOT = { ignoreWorkingCopy: true };

interface UntrackedBookmark {
  readonly name: string;
  readonly remote: string;
}

// As revset symbols, which jj's templates print names as, and which `jj bookmark track` accepts.
const UNTRACKED = String.raw`remote_bookmarks.filter(|b| !b.tracked()).map(|b| b.name() ++ "\t" ++ b.remote() ++ "\n").join("")`;

const untrackedAbove = (revset: string) =>
  Effect.map(
    logLines(`(${revset}):: & immutable_heads()`, UNTRACKED, AFTER_SNAPSHOT),
    EffectArray.map((line): UntrackedBookmark => {
      const [name, remote = ""] = EffectString.split(line, "\t");
      return { name, remote };
    }),
  );

const madeImmutable = (subject: string, untracked: readonly UntrackedBookmark[]): string => {
  const named = EffectArray.map(untracked, ({ name, remote }) => `${name}@${remote}`);
  // Jj 0.41 and 0.42 don't find a quoted name in `<name>@<remote>`.
  const commands = EffectArray.map(
    EffectRecord.toEntries(EffectArray.groupBy(untracked, ({ remote }) => remote)),
    ([remote, found]) =>
      CommandLine.display([
        "jj",
        "bookmark",
        "track",
        ...EffectArray.map(found, ({ name }) => name),
        "--remote",
        remote,
      ]),
  );
  return `${subject} is immutable, since untracked remote bookmarks are on it or above it: ${EffectArray.join(named, ", ")}; run \`${EffectArray.join(commands, " && ")}\``;
};

/** Why the revision, read as `revset`, is immutable, or none where it isn't. */
export const whyImmutable = (
  revision: string,
  revset: string,
): Effect.Effect<Option.Option<string>, JjFailed, Jj> =>
  Effect.gen(function* () {
    if ((yield* commitsAt(`(${revset}) & immutable()`, AFTER_SNAPSHOT)).length === 0) {
      return Option.none();
    }
    const untracked = yield* untrackedAbove(revset);
    return Option.some(
      untracked.length === 0
        ? `\`${revision}\` is immutable: \`immutable_heads()\`, such as a tag, holds it or a change above it`
        : madeImmutable(`\`${revision}\``, untracked),
    );
  });

/**
 * The `jj rebase` command that moves the bottom changes onto the trunk, or none without any. It
 * names a divergent change by its commit, since its change id names several.
 */
export const rebaseOntoTrunkCommand = (
  bottoms: string,
): Effect.Effect<Option.Option<string>, JjFailed, Jj> =>
  Effect.map(
    logLines(
      bottoms,
      String.raw`"-s " ++ if(divergent, commit_id.shortest(8), change_id.shortest(8)) ++ "\n"`,
      AFTER_SNAPSHOT,
    ),
    (rebased) =>
      rebased.length === 0
        ? Option.none()
        : Option.some(`jj rebase ${EffectArray.join(rebased, " ")} -d 'trunk()'`),
  );

const notOnTrunk = (revision: string, bottoms: string) =>
  Effect.gen(function* () {
    const command = yield* rebaseOntoTrunkCommand(bottoms);
    return yield* notAStack(
      Option.isNone(command)
        ? `\`${revision}\` is on no stack`
        : `\`${revision}\`'s stack isn't based on the trunk; run \`${command.value}\``,
    );
  });

// Says why the revision's stack came out empty.
const onNoStack = (revision: string) =>
  Effect.gen(function* () {
    const scratch = `(${revision}) & ${SCRATCH} & children(::trunk())`;
    if ((yield* commitsAt(scratch, AFTER_SNAPSHOT)).length > 0) {
      return yield* notAStack(
        `\`${revision}\` is the empty working copy on the trunk; name a change of a stack with \`-r\``,
      );
    }
    // A stack ends below the empty working copy.
    const top = `((${revision}) ~ ${SCRATCH}) | parents((${revision}) & ${SCRATCH})`;
    if ((yield* commitsAt(`(${top}) & ::trunk()`, AFTER_SNAPSHOT)).length > 0) {
      return yield* notAStack(`\`${revision}\` is already in the trunk`);
    }
    const immutable = yield* whyImmutable(revision, top);
    if (Option.isSome(immutable)) {
      return yield* notAStack(immutable.value);
    }
    return yield* notOnTrunk(revision, `roots(::(${top}) & mutable())`);
  });

/**
 * Checks that the logged changes form a chain, and returns them bottom to top, each with its
 * bookmark.
 *
 * A change with conflicts still belongs to the chain; only the commands that push or merge it fail.
 */
const chainOf = (
  changes: readonly LoggedChange[],
): Effect.Effect<readonly StackChange[], NotAStack> =>
  Effect.gen(function* () {
    const heads = EffectArray.filter(
      changes,
      ({ commitId }) => !EffectArray.some(changes, ({ parents }) => parents.includes(commitId)),
    );
    if (heads.length !== 1) {
      return yield* notAStack(
        "the stack has several heads, and a GitHub stack must be a chain:",
        labels(heads),
      );
    }
    const merges = EffectArray.filter(changes, ({ parents }) => parents.length > 1);
    if (merges.length > 0) {
      return yield* notAStack("merge commits can't be pull requests in a stack:", labels(merges));
    }
    const unnamed = EffectArray.filter(changes, ({ bookmarks }) => bookmarks.length === 0);
    if (unnamed.length > 0) {
      return yield* notAStack(
        "these changes have no bookmark naming their branch:",
        labels(unnamed),
      );
    }
    const conflicted = EffectArray.flatMap(
      changes,
      ({ conflictedBookmarks }) => conflictedBookmarks,
    );
    if (conflicted.length > 0) {
      return yield* notAStack(
        "these bookmarks point at two changes, one local and one from GitHub; keep one with `jj bookmark set <name> -r <revision>`:",
        conflicted,
      );
    }
    const several = EffectArray.filter(changes, ({ bookmarks }) => bookmarks.length > 1);
    if (several.length > 0) {
      return yield* notAStack(
        "a pull request has one branch, and these changes have several bookmarks:",
        EffectArray.map(several, ({ bookmarks }) => EffectArray.join(bookmarks, " ")),
      );
    }
    return EffectArray.map(
      changes,
      ({ bookmarks, changeId, commitId, conflict, description, label }) => ({
        bookmark: bookmarks[0] ?? "",
        changeId,
        commitId,
        conflict,
        description,
        label,
      }),
    );
  });

const chain = (revset: string, revision: string) =>
  Effect.flatMap(loggedChanges(revset), (changes) =>
    changes.length === 0 ? onNoStack(revision) : chainOf(changes),
  );

export const stackChanges = (
  revision: string,
): Effect.Effect<readonly StackChange[], JjFailed | NotAStack, Jj> =>
  chain(stackRevset(revision), revision);

export const downstackChanges = (
  revision: string,
): Effect.Effect<readonly StackChange[], JjFailed | NotAStack, Jj> =>
  chain(downstackRevset(revision), revision);

/**
 * The revision's change and those below it down to the trunk, mutable or not, for `merge`, which
 * can merge changes it can't rewrite.
 */
export const changesToTrunk = (
  revision: string,
): Effect.Effect<readonly StackChange[], JjFailed | NotAStack, Jj> =>
  Effect.gen(function* () {
    const reachable = `(::(${revision}) ~ ::trunk()) ~ ${SCRATCH}`;
    // Immutable changes without a bookmark are of a branch the stack is on.
    const below = `::((${reachable}) & immutable() ~ bookmarks())`;
    const stack = `(${reachable}) ~ ${below}`;
    const changes = yield* chain(stack, revision);
    const cut = `(${reachable}) & ${below}`;
    if ((yield* commitsAt(cut, AFTER_SNAPSHOT)).length > 0) {
      // Unless an untracked remote bookmark made a change of the stack, one with a bookmark,
      // immutable.
      const [untracked, bookmarked] = yield* Effect.all(
        [untrackedAbove(`heads(${cut})`), commitsAt(`(${cut}) & bookmarks()`, AFTER_SNAPSHOT)],
        { concurrency: "unbounded" },
      );
      return yield* untracked.length > 0 && bookmarked.length > 0
        ? notAStack(madeImmutable(`\`${revision}\` or a change below it`, untracked))
        : notOnTrunk(revision, `roots((${stack}) & mutable())`);
    }
    return changes;
  });

export const withoutConflicts = (
  changes: readonly StackChange[],
): Effect.Effect<readonly StackChange[], NotAStack> => {
  const conflicted = EffectArray.filter(changes, ({ conflict }) => conflict);
  return conflicted.length > 0
    ? notAStack("resolve the conflicts first:", labels(conflicted))
    : Effect.succeed(changes);
};
