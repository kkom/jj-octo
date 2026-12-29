import { Array as EffectArray, Effect, Option, Schema } from "effect";
import { CommandLine } from "effect/process";

import { GitHub } from "../../../clients/github/client";
import type { GitHubFailed } from "../../../clients/github/failure";
import type { BookmarkTargets } from "./bookmark-targets";
import type { StackChange } from "./changes";
import { symbolOf } from "./quoting";

export class WouldMerge extends Schema.TaggedError<WouldMerge, { readonly brand: unique symbol }>()(
  "WouldMerge",
  { message: Schema.String },
) {}

// The changes at and above the commit, whose branches the push gives it.
const holding = (stack: readonly StackChange[], commit: string | undefined) =>
  EffectArray.dropWhile(stack, ({ commitId }) => commitId !== commit);

/**
 * Fails where the push would make GitHub close a pull request outside the stack as merged. GitHub
 * does that once a pull request's base has its head. Here, a branch of the stack moved up onto the
 * commit that was pushed for another bookmark. Skips a bookmark that was deleted here: its commit
 * belongs to the stack now, so GitHub is right to close the pull request as merged.
 */
export const keepOthersOpen = (
  stack: readonly StackChange[],
  targets: BookmarkTargets,
): Effect.Effect<void, GitHubFailed | WouldMerge, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    for (const [name, { deleted, origin }] of targets) {
      const outside = !EffectArray.some(stack, ({ bookmark }) => bookmark === name);
      if (outside && !deleted && holding(stack, origin).length > 0) {
        const open = yield* github.openPullRequest(name);
        // Its head on GitHub can be newer than `origin`, since submit fetches only the stack.
        const merged = Option.filter(open, ({ base, head }) =>
          EffectArray.some(holding(stack, head), ({ bookmark }) => bookmark === base),
        );
        if (Option.isSome(merged)) {
          const { base, number } = merged.value;
          return yield* WouldMerge.make({
            message: `${base} now has the commit that was pushed for ${name}, so pushing it would make GitHub close #${number} as merged; run \`${CommandLine.display(["jj", "gh", "submit", "-r", symbolOf(name)])}\` first`,
          });
        }
      }
    }
  });
