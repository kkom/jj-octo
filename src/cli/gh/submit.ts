import { Command, Flag } from "effect/cli";

import { asUserError, provideGitHubFromOrigin, revisionFlag, withHelp } from "../command";
import { submit } from "./stack/push";

export const submitCommand = Command.make(
  "submit",
  {
    overwriteDescriptions: Flag.Boolean("overwrite-descriptions").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Where a description changed locally and on GitHub, send the local one instead of merging",
      ),
    ),
    publish: Flag.Boolean("publish").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Open new pull requests ready for review, and mark existing drafts ready",
      ),
    ),
    revision: revisionFlag("The top change to submit"),
  },
  ({ overwriteDescriptions, publish, revision }) =>
    asUserError(submit(revision, { draft: !publish, overwriteDescriptions })),
).pipe(
  provideGitHubFromOrigin,
  withHelp(
    "Push a change and the ones below it, and open their pull requests",
    "Pushes each change's bookmark, and opens a pull request for each branch without one, titled and described from the change's description. Bases each pull request on the branch below, and the bottom one on the default branch.",
    "Opens new pull requests as drafts. `--publish` opens them ready for review and marks existing drafts ready after the push.",
    "Keeps each pull request's title and body equal to its change's description, less the description's trailers, which stay in the change: it writes GitHub edits into the change, sends local edits, and merges edits on both sides line by line. Edits to the same lines stop the submit before any push. It sends local edits before it pushes, so the workflows that the push starts read them. It records the last agreed description in `jj-octo/pr-descriptions` under the main workspace's `.jj/repo`, so it also sends local edits pushed with `jj git push`.",
    "First, syncs only the submitted stack, as `jj gh sync` does: fetches the trunk and the submitted changes' branches, drops the merged changes, takes GitHub's changes to the branches, and rebases the stack onto the trunk.",
    "Stops before changing anything where a submitted change's branch was deleted on GitHub and the change doesn't count as merged: no pull request from it merged, another commit merged, or you edited it since. It says how to push the change again or drop it.",
    "Fails before any push where the rebase would conflict, including in a change above the one submitted. It leaves the stack in place, unless some of it merged: then it rebases the rest even so, recording the conflicts.",
    "Registers the pull requests as one GitHub stack, unless there is only one. After a reorder, insertion or dropped change, it dissolves the GitHub stack and registers it again under a new number. The pull requests stay open, including that of a change moved out of the stack.",
    "Sets each pull request's base before it pushes the branch, so the workflows that the push starts compare the pull request with the branch below. After a reorder or insertion, this takes several pushes, from the bottom up. Where you moved a bookmark up and another change has the commit pushed for it, those workflows can compare its pull request with the default branch.",
    "Turns auto-merge off while it changes a stack, since GitHub lets no pull request with auto-merge into one, then on again with the same merge method and GitHub's default commit message. Leaves it off above a pull request that had it off, since it would merge that one too. In a Claude Code cloud session (`CLAUDE_CODE_REMOTE` is `true`), leaves it off in every stack, since the GitHub proxy can't turn it on there. Prints each pull request where it's still off.",
    "Closes the pull request of each change you abandoned in this repository, and comments why. It does this before it changes the stack, and only where the pull requests are in a GitHub stack.",
  ),
);
