import { Array as EffectArray, Effect } from "effect";

import type { Jj, JjFailed } from "../../../clients/jj";
import {
  anyOf,
  changeIdsAt,
  changeRevset,
  commitsAt,
  logLines,
  type ReadLogOptions,
} from "./changes";

// The stacks a sync leaves in place. Each is selected by its bottom changes' change ids, which
// follow a change that another workspace's jj command rewrites meanwhile. A copy of a divergent
// bottom change on a synced stack stays out.

export const ORIGIN_BRANCHES = 'remote_bookmarks(remote=exact:"origin")';

export interface SkippedStacks {
  /** Whether a skipped stack has a bookmark or a branch on GitHub. */
  readonly hasBranches: boolean;
  readonly revset: string;
}

export const NONE_SKIPPED: SkippedStacks = { hasBranches: false, revset: "none()" };

const rootsOf = (others: string, synced: string, options?: ReadLogOptions) =>
  Effect.map(changeIdsAt(`roots(${others})`, options), (roots) =>
    roots.length === 0
      ? "none()"
      : `((${anyOf(EffectArray.map(roots, (root) => changeRevset(root)))}):: & mutable()) ~ (${synced})`,
  );

/** For `sync`: the stacks that only other workspaces' working copies are on. */
export const otherWorkspacesStacks: Effect.Effect<SkippedStacks, JjFailed, Jj> = Effect.gen(
  function* () {
    const synced = "reachable(@, mutable())";
    // Unlike `stackRevset`, keeps another workspace's empty working copy, the whole of a stack it
    // just started.
    const others = `reachable(working_copies() ~ @, mutable()) ~ ${synced}`;
    const revset = yield* rootsOf(others, synced);
    if (revset === "none()") {
      return NONE_SKIPPED;
    }
    const branched = yield* commitsAt(`(${others}) & (bookmarks() | ${ORIGIN_BRANCHES})`);
    return { hasBranches: branched.length > 0, revset };
  },
);

/**
 * Every stack but the revision's. Excludes that stack by its commits as read now, since a merged
 * change can diverge with a copy on another stack, and by its bookmarks, which follow the changes
 * the abandon and rebase rewrite. Reads after the caller's snapshot of the working copy.
 */
export const stacksOtherThan = (revision: string): Effect.Effect<string, JjFailed, Jj> =>
  Effect.gen(function* () {
    const logged = yield* logLines(
      `reachable(${revision}, mutable())`,
      String.raw`commit_id ++ "\n" ++ local_bookmarks.map(|b| "bookmarks(exact:" ++ b.name().escape_json() ++ ")\n").join("")`,
      { ignoreWorkingCopy: true },
    );
    const synced = `reachable(${anyOf(logged)}, mutable())`;
    return yield* rootsOf(`mutable() ~ ${synced}`, synced, { ignoreWorkingCopy: true });
  });
