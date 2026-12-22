import { Array as EffectArray, Console, Effect } from "effect";

import { GitHub } from "../../clients/github/client";
import { GitHubFailed } from "../../clients/github/failure";
import type { WorkflowRunId } from "../../clients/github/types";
import type { StackChange } from "./stack/changes";

// GitHub lists a run some seconds after it creates it, so a listing right after the merge misses
// the runs of a pull request published just before. These listings span 20 seconds.
const LISTINGS = 5;
const BETWEEN_LISTINGS = "5 seconds";

interface Attempts {
  readonly cancelled: number;
  readonly failures: readonly GitHubFailed[];
  /** A run stays unfinished for a while after its cancel, and one whose cancel failed isn't retried. */
  readonly tried: readonly WorkflowRunId[];
}

/** Cancels the unfinished workflow runs of the merged changes' pull requests. */
export const cancelPullRequestRuns = (
  changes: readonly StackChange[],
): Effect.Effect<void, GitHubFailed, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    yield* Console.error(
      "looking for the merged pull requests' unfinished workflow runs for 20 seconds",
    );
    const { cancelled, failures } = yield* Effect.reduce(
      EffectArray.range(1, LISTINGS),
      (): Attempts => ({ cancelled: 0, failures: [], tried: [] }),
      (attempts, listing) =>
        Effect.gen(function* () {
          if (listing > 1) {
            yield* Effect.sleep(BETWEEN_LISTINGS);
          }
          const listed = yield* Effect.forEach(
            changes,
            ({ bookmark, commitId }) =>
              github.unfinishedRuns({ branch: bookmark, commit: commitId }),
            { concurrency: 4 },
          );
          const runs = EffectArray.filter(listed.flat(), (run) => !attempts.tried.includes(run));
          const [outcomes, failed] = yield* Effect.partition(runs, (run) => github.cancelRun(run), {
            concurrency: 4,
          });
          return {
            cancelled:
              attempts.cancelled +
              EffectArray.filter(outcomes, (outcome) => outcome === "cancelled").length,
            failures: [...attempts.failures, ...failed],
            tried: [...attempts.tried, ...runs],
          };
        }),
    );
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
