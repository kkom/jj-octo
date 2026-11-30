import { Array as EffectArray, Console, Effect, Exit, Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";

import { GitHub } from "../../clients/github/client";
import { GitHubFailed } from "../../clients/github/failure";
import type { PullRequest, PullRequestNumber } from "../../clients/github/types";
import type { Jj, JjFailed } from "../../clients/jj";
import type { PrDescriptions } from "../../clients/pr-descriptions";
import { asUserError, provideGitHubFromOrigin, revisionFlag, withHelp } from "../command";
import { bookmarkTargets } from "./stack/bookmark-targets";
import { changesToTrunk, whyImmutable } from "./stack/chain";
import {
  anyOf,
  bookmarkRevset,
  bookmarksAt,
  type NotAStack,
  pushedState,
  type StackChange,
  stackRevset,
  upstackRevset,
} from "./stack/changes";
import { bookmarksBeforeFetch } from "./stack/combine";
import type { NotCombined } from "./stack/reconcile";
import { reconcileStack } from "./stack/sync-stack";
import { trunkAndDownstack, type TrunkMismatch } from "./stack/trunk";

export class NotMergeable extends Schema.TaggedError<
  NotMergeable,
  { readonly brand: unique symbol }
>()("NotMergeable", { message: Schema.String }) {}

const numbered = (pullRequests: readonly PullRequestNumber[]): string =>
  EffectArray.join(
    EffectArray.map(pullRequests, (number) => `#${number}`),
    ", ",
  );

const SYNC_HINT =
  "run `jj gh sync`, with `--all-workspaces` where only other workspaces' working copies are on the stack";

/**
 * The top change's pull request. Checks that the lowest open one is based on the trunk, and that
 * the changes below it merged, as where the checkout hasn't synced since.
 */
const pullRequestToMerge = (changes: readonly StackChange[], trunk: string) =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const opened = yield* Effect.forEach(
      changes,
      ({ bookmark }) => github.openPullRequest(bookmark),
      { concurrency: "unbounded" },
    );
    const top = changes.at(-1)?.bookmark ?? "";
    const pullRequest = opened.at(-1) ?? Option.none();
    if (Option.isNone(pullRequest)) {
      return yield* NotMergeable.make({
        message: `no open pull request for ${top}; run \`jj gh submit\` first`,
      });
    }
    const unmerged = yield* Effect.filter(
      EffectArray.filter(changes, (_, index) => Option.isNone(opened[index] ?? Option.none())),
      ({ bookmark, commitId }) =>
        Effect.map(
          github.pullRequestsFrom(bookmark),
          (listed) =>
            !EffectArray.some(listed, ({ head, state }) => state === "merged" && head === commitId),
        ),
      { concurrency: "unbounded" },
    );
    if (unmerged.length > 0) {
      return yield* NotMergeable.make({
        message: `no open pull request for ${EffectArray.join(
          EffectArray.map(unmerged, ({ bookmark }) => bookmark),
          ", ",
        )}; run \`jj gh submit\` first`,
      });
    }
    const [lowest] = EffectArray.flatMap(changes, ({ bookmark }, index) => {
      const open = opened[index] ?? Option.none();
      return Option.isSome(open) ? [{ bookmark, ...open.value }] : [];
    });
    if (lowest !== undefined && lowest.base !== trunk) {
      return yield* NotMergeable.make({
        message: `#${lowest.number} of ${lowest.bookmark} is based on ${lowest.base}, not the trunk; run \`jj gh submit\` first`,
      });
    }
    return { lowest: lowest?.number ?? pullRequest.value.number, pullRequest: pullRequest.value };
  });

const mergeOnGitHub = (
  { base, number }: PullRequest,
  { lowest, trunk }: { readonly lowest: PullRequestNumber; readonly trunk: string },
) =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const stack = yield* github.stackOf(number);
    if (Option.isSome(stack)) {
      const { unmerged } = stack.value;
      yield* Console.error(`merging ${numbered(unmerged.slice(0, unmerged.indexOf(number) + 1))}`);
      return yield* github.mergeStack(number);
    }
    // Outside a GitHub stack, a merge goes into the pull request's base and takes nothing below it.
    if (base !== trunk) {
      return yield* NotMergeable.make({
        message: `#${number} isn't in a GitHub stack and its base is ${base}, not the trunk; run \`jj gh submit\` to register the stack, or merge the changes below it first`,
      });
    }
    if (lowest !== number) {
      return yield* NotMergeable.make({
        message: `#${number} isn't in a GitHub stack, and #${lowest} below it is open; run \`jj gh submit\` to register the stack, or merge the changes below it first`,
      });
    }
    yield* Console.error(`merging ${numbered([number])}`);
    yield* github.mergePullRequest(number);
    return "merged" as const;
  });

const cancelPullRequestRuns = (changes: readonly StackChange[]) =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const runs = (yield* Effect.forEach(
      changes,
      ({ bookmark, commitId }) => github.unfinishedRuns({ branch: bookmark, commit: commitId }),
      { concurrency: 4 },
    )).flat();
    const [outcomes, failures] = yield* Effect.partition(runs, (run) => github.cancelRun(run), {
      concurrency: 4,
    });
    const cancelled = EffectArray.filter(outcomes, (outcome) => outcome === "cancelled").length;
    yield* Console.error(
      `cancelled ${cancelled} workflow ${cancelled === 1 ? "run" : "runs"} of the merged pull requests`,
    );
    if (failures.length > 0) {
      return yield* GitHubFailed.make({
        message: EffectArray.join(
          [
            `couldn't cancel ${failures.length} of the merged pull requests' workflow runs:`,
            ...EffectArray.map(failures, ({ message }) => message),
          ],
          "\n",
        ),
      });
    }
  });

const syncMerged = (
  merged: readonly StackChange[],
  { top, trunk }: { readonly top: string; readonly trunk: string },
) =>
  Effect.gen(function* () {
    // Read again, since a snapshot during the merge can rewrite a bookmarked working copy.
    const targets = yield* bookmarkTargets;
    const before = yield* bookmarksBeforeFetch(stackRevset(bookmarkRevset(top)), targets);
    yield* reconcileStack(bookmarkRevset(top), { before, merged, trunk });
  });

export type MergeFailed =
  | GitHubFailed
  | JjFailed
  | NotAStack
  | NotCombined
  | NotMergeable
  | TrunkMismatch;

export const merge = (
  revision: string,
  { cancelPrRuns }: { readonly cancelPrRuns: boolean },
): Effect.Effect<void, MergeFailed, GitHub | Jj | PrDescriptions> =>
  Effect.gen(function* () {
    const { downstack: changes, trunk } = yield* trunkAndDownstack(changesToTrunk(revision));
    const [bottom] = changes;
    const top = changes.at(-1)?.bookmark ?? "";

    // GitHub merges what was pushed, so a later edit would be stranded on a change whose branch is
    // gone.
    const targets = yield* bookmarkTargets;
    const unpushed = EffectArray.filter(
      changes,
      (change) => pushedState(targets.get(change.bookmark), change) !== "pushed",
    );
    if (unpushed.length > 0) {
      return yield* NotMergeable.make({
        message: `these changes aren't pushed: ${EffectArray.join(
          EffectArray.map(unpushed, ({ bookmark }) => bookmark),
          ", ",
        )}; run \`jj gh submit\` first`,
      });
    }
    const github = yield* GitHub;
    const [{ lowest, pullRequest }, immutable, unopened] = yield* Effect.all(
      [
        pullRequestToMerge(changes, trunk),
        // Where any merged change is immutable, the bottom one is.
        bottom === undefined ? Effect.succeedNone : whyImmutable(bottom.bookmark, bottom.commitId),
        bookmarksAt(upstackRevset(bookmarkRevset(top))).pipe(
          Effect.flatMap((above) =>
            // Only a hint, so a failed lookup drops it rather than fail the merge.
            Effect.filter(
              above,
              (bookmark) => Effect.map(github.openPullRequest(bookmark), Option.isNone),
              { concurrency: "unbounded" },
            ).pipe(Effect.orElseSucceed(() => [])),
          ),
        ),
      ],
      { concurrency: "unbounded" },
    );

    if ((yield* mergeOnGitHub(pullRequest, { lowest, trunk })) === "enqueued") {
      yield* Console.error(
        `queued to merge; once it has, ${SYNC_HINT}${cancelPrRuns ? ", and cancel the workflow runs yourself" : ""}`,
      );
      return;
    }
    yield* Console.error(`merged up to #${pullRequest.number}`);
    // The sync and the cancels fail after the rest, so the merged pull requests' runs are still
    // cancelled and the output still printed.
    const syncing = yield* Effect.exit(
      Option.match(immutable, {
        onNone: () => syncMerged(changes, { top, trunk }),
        onSome: (reason) =>
          Console.error(`left the stack as it was: ${reason}; once it's mutable, ${SYNC_HINT}`),
      }),
    );
    const cancelling = cancelPrRuns
      ? yield* Effect.exit(cancelPullRequestRuns(changes))
      : Exit.void;
    // The sync forgets a bookmark whose change it empties.
    const present =
      unopened.length === 0
        ? []
        : yield* bookmarksAt(
            anyOf(EffectArray.map(unopened, (bookmark) => bookmarkRevset(bookmark))),
          ).pipe(Effect.orElseSucceed(() => []));
    const left = EffectArray.filter(unopened, (bookmark) => present.includes(bookmark));
    if (left.length > 0) {
      yield* Console.error(
        `no pull request yet for ${EffectArray.join(left, ", ")}; \`jj gh submit\` opens ${left.length === 1 ? "it" : "them"}`,
      );
    }
    yield* syncing;
    yield* cancelling;
  });

export const mergeCommand = Command.make(
  "merge",
  {
    cancelPrRuns: Flag.Boolean("cancel-pr-runs").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "After merging, cancel the merged pull requests' unfinished workflow runs",
      ),
    ),
    revision: revisionFlag("The top change to merge"),
  },
  ({ cancelPrRuns, revision }) => asUserError(merge(revision, { cancelPrRuns })),
).pipe(
  provideGitHubFromOrigin,
  withHelp(
    "Merge the pull requests of a change and the ones below it",
    "Prints which pull requests it merges, then squash-merges them. Fails before merging if a change has unpushed edits. The changes needn't be mutable.",
    "Pull requests in a GitHub stack merge with those below them, all or none. One outside a stack merges alone, and only if based on the trunk.",
    "Then fetches, abandons the merged changes and rebases the rest of their stack onto the trunk. Leaves other stacks. Where a change on the stack is immutable, such as under an untracked remote bookmark, leaves the stack and says how to fix it.",
    "Pushes nothing and changes no other pull request. Names the changes above that have no pull request; `jj gh submit` opens them.",
    "With `--cancel-pr-runs`, cancels the merged pull requests' unfinished workflow runs after the sync, even where the sync fails. Where a cancel fails, it tries the rest, then fails.",
    "Where GitHub queues the merge, `merge` neither syncs nor cancels runs. Once the pull requests merge, run `jj gh sync`, with `--all-workspaces` where only other workspaces' working copies are on the stack.",
  ),
);
