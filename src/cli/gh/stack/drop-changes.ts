import { Array as EffectArray, Console, Effect } from "effect";

import { Jj, type JjFailed } from "../../../clients/jj";
import type { BookmarkTargets } from "./bookmark-targets";
import { anyOf, changeIdsAt, changeRevset, commitsAt } from "./changes";
import type { BookmarkBeforeFetch } from "./combine";
import { rebaseOntoTrunk } from "./rebase-onto-trunk";
import type { MergedChange } from "./reconcile";

// Drops the changes that GitHub merged or whose branches it deleted, after a fetch, for `sync` and
// `submit`.

const mergedRevsetOf = (merged: readonly MergedChange[], skipped: string): string =>
  `(${anyOf(EffectArray.map(merged, ({ changeId }) => changeRevset(changeId)))}) & mutable() ~ (${skipped})`;

/**
 * Moves the changes on the merged ones onto the trunk, with everything on them.
 *
 * It runs before the merged changes are abandoned, since jj then rebases the changes on them to
 * their parent. A file that a merged change adds and the next one deletes is in neither commit
 * then, so a later rebase onto the trunk would bring it back, with no conflict.
 */
export const moveOffMerged = (
  merged: readonly MergedChange[],
  skipped: string,
): Effect.Effect<void, JjFailed, Jj> =>
  Effect.gen(function* () {
    if (merged.length === 0) {
      return;
    }
    const mergedRevset = `(${mergedRevsetOf(merged, skipped)})`;
    // Leaves out a change with an unmerged change below it, which the trunk doesn't have, and a
    // hidden commit, which `skipped` can name.
    const above = `(children(${mergedRevset}) & roots(trunk()..(${mergedRevset}::) ~ ${mergedRevset}) & mutable() & ::visible_heads()) ~ (${skipped})`;
    const required = yield* changeIdsAt(above);
    yield* rebaseOntoTrunk(above, required);
  });

/** Abandons the merged changes, and returns the ids of the changes on them, which the rebase keeps. */
export const abandonMerged = (
  merged: readonly MergedChange[],
  skipped: string,
): Effect.Effect<readonly string[], JjFailed, Jj> =>
  Effect.gen(function* () {
    if (merged.length === 0) {
      return [];
    }
    const jj = yield* Jj;
    const mergedRevset = mergedRevsetOf(merged, skipped);
    const required = yield* changeIdsAt(`(${mergedRevset}):: ~ (${mergedRevset})`);
    yield* jj.run(["abandon", mergedRevset]);
    yield* Console.error(
      `abandoned the changes whose pull requests merged: ${EffectArray.join(
        EffectArray.map(merged, ({ bookmark }) => bookmark),
        ", ",
      )}`,
    );
    return required;
  });

/**
 * Abandons the changes whose branches were deleted on GitHub without merging, where they weren't
 * changed since their push and no bookmark holds them, as a plain `jj git fetch` does.
 */
export const abandonDeleted = (
  before: readonly BookmarkBeforeFetch[],
  fetched: BookmarkTargets,
  skipped: string,
): Effect.Effect<void, JjFailed, Jj> =>
  Effect.gen(function* () {
    const deleted = EffectArray.filter(
      before,
      ({ local, name, remote }) => local === remote && fetched.get(name)?.origin === undefined,
    );
    const revset = `(${anyOf(EffectArray.map(deleted, ({ change }) => changeRevset(change)))}) & mutable() ~ ::(bookmarks() | remote_bookmarks()) ~ (${skipped})`;
    if (deleted.length > 0 && (yield* commitsAt(revset)).length > 0) {
      const jj = yield* Jj;
      yield* jj.run(["abandon", revset]);
    }
  });
