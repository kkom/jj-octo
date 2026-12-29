import { Array as EffectArray, Console, Effect } from "effect";
import { Command, Flag } from "effect/cli";

import type { GitHub } from "../../clients/github/client";
import type { GitHubFailed } from "../../clients/github/failure";
import type { Jj, JjFailed } from "../../clients/jj";
import type { PrDescriptions } from "../../clients/pr-descriptions";
import { asUserError, provideGitHubFromOrigin, withHelp } from "../command";
import { bookmarkTargets } from "./stack/bookmark-targets";
import { changesIn, logLines, parseString, SCRATCH } from "./stack/changes";
import { bookmarksBeforeFetch, pushedOf } from "./stack/combine";
import {
  fetchBranches,
  mergedOnGitHub,
  type NotCombined,
  reconcile,
  STACK_ROOTS_NOT_ON_TRUNK,
} from "./stack/reconcile";
import { NONE_SKIPPED, ORIGIN_BRANCHES, otherWorkspacesStacks } from "./stack/skipped-stacks";
import { checkedTrunk } from "./stack/trunk";

// Includes branches whose local bookmark was deleted, which the fetch still updates or removes.
const syncedBranches = (skipped: string) =>
  logLines(
    `(mutable() & ${ORIGIN_BRANCHES}) ~ (${skipped})`,
    String.raw`remote_bookmarks.filter(|b| b.remote() == "origin").map(|b| json(b.name()) ++ "\n").join("")`,
  ).pipe(Effect.map((names) => EffectArray.map(names, (name) => parseString(name))));

const notSynced = (skipped: string) =>
  changesIn(`(${STACK_ROOTS_NOT_ON_TRUNK}) & (${skipped}) ~ ${SCRATCH}`);

const allWorkspacesFlag: Flag.Flag<boolean> = Flag.Boolean("all-workspaces").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Also sync the stacks that only other workspaces' working copies are on"),
);

export interface SyncOptions {
  readonly allWorkspaces: boolean;
  /** From `checkedTrunk`. */
  readonly trunk: string;
}

export const sync = ({
  allWorkspaces,
  trunk,
}: SyncOptions): Effect.Effect<
  void,
  GitHubFailed | JjFailed | NotCombined,
  GitHub | Jj | PrDescriptions
> =>
  Effect.gen(function* () {
    const skipped = allWorkspaces ? NONE_SKIPPED : yield* otherWorkspacesStacks;
    const targets = yield* bookmarkTargets;
    const before = yield* bookmarksBeforeFetch(`mutable() ~ (${skipped.revset})`, targets);
    const merged = yield* mergedOnGitHub(before);
    // Also where the sync fails, possibly after rebasing the stacks.
    const reportNotSynced = Effect.gen(function* () {
      const stacks = yield* notSynced(skipped.revset);
      if (stacks.length > 0) {
        yield* Console.error(
          `didn't sync the stacks that only other workspaces' working copies are on: ${EffectArray.join(
            EffectArray.map(stacks, (name) => `"${name}"`),
            ", ",
          )}; \`jj gh sync --all-workspaces\` syncs them`,
        );
      }
    });
    yield* reconcile({
      before,
      bookmarks: EffectArray.map(before, ({ name }) => name),
      fetch: skipped.hasBranches
        ? fetchBranches([
            trunk,
            ...EffectArray.map(pushedOf(before), ({ name }) => name),
            ...(yield* syncedBranches(skipped.revset)),
          ])
        : [],
      merged,
      skipped: skipped.revset,
      stacks: "all()",
    }).pipe(
      Effect.ensuring(skipped === NONE_SKIPPED ? Effect.void : Effect.ignore(reportNotSynced)),
    );
  });

export const syncCommand = Command.make(
  "sync",
  {
    allWorkspaces: allWorkspacesFlag,
  },
  ({ allWorkspaces }) =>
    asUserError(
      Effect.gen(function* () {
        const trunk = yield* checkedTrunk;
        yield* sync({ allWorkspaces, trunk });
      }),
    ),
).pipe(
  provideGitHubFromOrigin,
  withHelp(
    "Fetch, and rebase the stacks onto the trunk",
    "Fetches, then rebases the unmerged changes onto the trunk, keeping each on the changes below it. Abandons each change whose pull request merged and forgets its bookmark, unless you edited it after the merge.",
    "Skips stacks only other workspaces' working copies are on, unless you pass `--all-workspaces`. A workspace whose directory you deleted counts until `jj workspace forget`. Where skipped stacks have branches, fetches only the trunk and the synced stacks' branches.",
    "Leaves a stack that would conflict with the trunk in place and names it; rebase it with `jj rebase` when ready. Rebases the rest of a stack whose changes merged even where that conflicts, recording the conflict in the change.",
    "Squashes commits added to a branch on GitHub into its local change, even one with local edits. Where GitHub only rebased a branch, keeps the local change.",
    "Fails before fetching if `trunk()` isn't GitHub's default branch, which `jj-octo init` sets.",
    "Pushes nothing and changes no pull request; `jj gh submit` updates them.",
  ),
);
