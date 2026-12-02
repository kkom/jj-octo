import {
  Array as EffectArray,
  Console,
  Effect,
  Option,
  Schema,
  String as EffectString,
} from "effect";

import { Git, type GitFailed } from "../../../clients/git";
import type { GitHub } from "../../../clients/github/client";
import type { GitHubFailed } from "../../../clients/github/failure";
import { Jj, type JjFailed } from "../../../clients/jj";
import type { PrDescriptions } from "../../../clients/pr-descriptions";
import { formatJson } from "../../../json";
import { bookmarkTargets } from "./bookmark-targets";
import { rebaseOntoTrunkCommand } from "./chain";
import {
  anyOf,
  bookmarkRevset,
  changeIdsAt,
  changeRevset,
  downstackRevset,
  lines,
  loggedChanges,
  logLines,
  SCRATCH,
  stackRevset,
} from "./changes";
import { type BookmarkBeforeFetch, bookmarksBeforeFetch, pushedOf } from "./combine";
import {
  fetchBranches,
  type MergedChange,
  mergedHeadsOf,
  mergedIn,
  type NotCombined,
  notMerged,
  reconcile,
  STACK_ROOTS_NOT_ON_TRUNK,
} from "./reconcile";
import { stacksOtherThan } from "./skipped-stacks";

// Syncs one stack, for `submit` and `merge`.

export class BranchesDeleted extends Schema.TaggedError<
  BranchesDeleted,
  { readonly brand: unique symbol }
>()("BranchesDeleted", { message: Schema.String }) {}

export class ConflictsWithTrunk extends Schema.TaggedError<
  ConflictsWithTrunk,
  { readonly brand: unique symbol }
>()("ConflictsWithTrunk", { message: Schema.String }) {}

const whyDeleted = (heads: readonly string[], { remote }: BookmarkBeforeFetch): string => {
  if (remote !== undefined && heads.includes(remote)) {
    return "its pushed commit merged, and the change was edited since";
  }
  return heads.length > 0
    ? "a pull request from it merged, but not the commit pushed for this change"
    : "no pull request from it merged";
};

// Reads `origin` without a fetch. GitHub changes a branch when it rebases a stack whose bottom
// merged.
const changedOnGitHub = (bookmarks: readonly BookmarkBeforeFetch[]) =>
  Effect.gen(function* () {
    const pushed = pushedOf(bookmarks);
    // With no refs named, ls-remote lists every branch.
    if (pushed.length === 0) {
      return { changed: [], deleted: [] };
    }
    const git = yield* Git;
    // Jj's own git repository, which a jj workspace without its own `.git` also has. Its path
    // doesn't depend on the working copy, so the read skips the snapshot.
    const jj = yield* Jj;
    const gitDirectory = yield* jj
      .read(["git", "root", "--ignore-working-copy"])
      .pipe(Effect.map(EffectString.trim));
    const output = yield* git.read([
      "--git-dir",
      gitDirectory,
      "ls-remote",
      "origin",
      ...EffectArray.map(pushed, ({ name }) => `refs/heads/${name}`),
    ]);
    const onGitHub = new Map(
      EffectArray.map(lines(output), (line) => {
        const [commit, ref = ""] = EffectString.split(line, "\t");
        return [EffectString.replace(/^refs\/heads\//u, "")(ref), commit];
      }),
    );
    return {
      changed: EffectArray.map(
        EffectArray.filter(
          pushed,
          ({ name, remote }) => onGitHub.has(name) && onGitHub.get(name) !== remote,
        ),
        ({ name }) => name,
      ),
      deleted: EffectArray.filter(pushed, ({ name }) => !onGitHub.has(name)),
    };
  });

/**
 * Fetches the trunk and the stack's branches, abandons the merged changes, and rebases the rest of
 * the revision's stack onto the trunk. Leaves other stacks. Returns a revset of the stack's changes,
 * read after the sync.
 */
export const reconcileStack = (
  revision: string,
  {
    before,
    merged,
    trunk,
  }: {
    readonly before: readonly BookmarkBeforeFetch[];
    readonly merged: readonly MergedChange[];
    /** From `checkedTrunk`. */
    readonly trunk: string;
  },
): Effect.Effect<string, JjFailed | NotCombined, Jj | PrDescriptions> =>
  Effect.gen(function* () {
    // The whole stack is rebased, so changes above the revision keep their place.
    const whole = stackRevset(revision);
    // With the working copies on top, which follow the stack even where all of it merged. The
    // callers' reads of `before` snapshotted the working copy.
    const [output, skipped] = yield* Effect.all(
      [
        logLines(
          `(${whole}) | (working_copies() & children(${whole}))`,
          String.raw`change_id ++ "\t" ++ self.contained_in(${formatJson(whole)}) ++ "\t" ++ local_bookmarks.map(|b| b.name()).join(" ") ++ "\n"`,
          { ignoreWorkingCopy: true },
        ),
        stacksOtherThan(revision),
      ],
      { concurrency: "unbounded" },
    );
    const logged = EffectArray.map(output, (line) => {
      const [change, inStack, names = ""] = EffectString.split(line, "\t");
      return {
        change,
        inStack: inStack === "true",
        names: names === "" ? [] : EffectString.split(names, " "),
      };
    });
    const bookmarks = EffectArray.flatMap(logged, ({ inStack, names }) => (inStack ? names : []));
    const unnamed = EffectArray.flatMap(logged, ({ change, names }) =>
      names.length === 0 ? [change] : [],
    );
    const stacks = `::(${anyOf([
      ...EffectArray.map(bookmarks, (name) => bookmarkRevset(name)),
      ...EffectArray.map(unnamed, (change) => changeRevset(change)),
      // The working copy that a fetch starts on the old trunk, where it abandoned the whole stack.
      `@ & ${SCRATCH} & children(::trunk())`,
    ])})`;
    yield* reconcile({
      before,
      bookmarks,
      fetch: fetchBranches([trunk, ...EffectArray.map(pushedOf(before), ({ name }) => name)]),
      merged,
      skipped,
      stacks,
    });
    return `((${stacks}) & mutable()) ~ (${skipped})`;
  });

/**
 * Fetches only the trunk and the branches of the revision and the changes below it, then rebases
 * the revision's stack onto the trunk, leaving other stacks. Changes nothing where a branch was
 * deleted on GitHub without its change merging. Fails where the rebase would conflict, leaving the
 * stack in place, and where it gave the stack new conflicts, after a merge.
 */
export const syncStack = (
  revision: string,
  trunk: string,
): Effect.Effect<
  void,
  BranchesDeleted | ConflictsWithTrunk | GitFailed | GitHubFailed | JjFailed | NotCombined,
  Git | GitHub | Jj | PrDescriptions
> =>
  Effect.gen(function* () {
    // The changes above the revision aren't submitted, so they sync only by following these.
    const downstack = downstackRevset(revision);
    const targets = yield* bookmarkTargets;
    const before = yield* bookmarksBeforeFetch(downstack, targets);
    // `bookmarksBeforeFetch` snapshotted the working copy.
    const [heads, onGitHub, conflictedBefore] = yield* Effect.all(
      [
        mergedHeadsOf(before),
        changedOnGitHub(before),
        changeIdsAt(`conflicts() & (${stackRevset(revision)})`, { ignoreWorkingCopy: true }),
      ],
      { concurrency: "unbounded" },
    );
    const merged = yield* mergedIn(before, heads);
    const changed = EffectArray.filter(onGitHub.changed, notMerged(merged));
    // A fetch would delete the local bookmark, and its commit where nothing else keeps it. That's
    // right only for merged work, which a merged pull request with another head doesn't prove:
    // GitHub may have added commits before merging, or the name may be reused.
    const deleted = EffectArray.filter(onGitHub.deleted, ({ name }) => notMerged(merged)(name));
    if (deleted.length > 0) {
      return yield* BranchesDeleted.make({
        message: EffectArray.join(
          [
            "these branches were deleted on GitHub, so nothing was changed:",
            ...EffectArray.map(
              deleted,
              (bookmark) => `${bookmark.name}: ${whyDeleted(heads[bookmark.name] ?? [], bookmark)}`,
            ),
            "to push a change again, run `jj bookmark forget --include-remotes <name>`, then `jj bookmark create <name> -r <change>`; to drop one, run `jj abandon <change>`",
          ],
          "\n",
        ),
      });
    }
    const found = [
      ...EffectArray.map(merged, ({ bookmark }) => `${bookmark} merged`),
      ...EffectArray.map(changed, (name) => `${name} changed`),
    ];
    if (found.length > 0) {
      yield* Console.error(`on GitHub, ${EffectArray.join(found, ", ")}`);
    }
    const stack = yield* reconcileStack(revision, { before, merged, trunk });
    // The rebase's jj commands snapshotted the working copy.
    const [command, conflictedAfter] = yield* Effect.all(
      [
        // The rebase leaves a stack off the trunk only where it would conflict.
        rebaseOntoTrunkCommand(`(${STACK_ROOTS_NOT_ON_TRUNK}) & (${stack})`),
        loggedChanges(`(conflicts() & (${stack})) ~ ${SCRATCH}`, { ignoreWorkingCopy: true }),
      ],
      { concurrency: "unbounded" },
    );
    if (Option.isSome(command)) {
      return yield* ConflictsWithTrunk.make({
        message: `the stack conflicts with the trunk, so nothing was pushed; run \`${command.value}\`, resolve the conflicts, then submit again`,
      });
    }
    // A stack with a merged change is rebased even where that conflicts, since its base is gone.
    const conflicted = EffectArray.filter(
      conflictedAfter,
      ({ changeId }) => !conflictedBefore.includes(changeId),
    );
    if (conflicted.length > 0) {
      return yield* ConflictsWithTrunk.make({
        message: EffectArray.join(
          [
            "the rebase onto the trunk gave these changes conflicts, so nothing was pushed; resolve them, then submit again:",
            ...EffectArray.map(conflicted, ({ label }) => label),
          ],
          "\n",
        ),
      });
    }
  });
