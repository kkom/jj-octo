import { Array as EffectArray, Console, Effect, Equal, Match, Option, Schema } from "effect";

import { GitHub } from "../../../clients/github/client";
import type { GitHubFailed } from "../../../clients/github/failure";
import {
  numbered,
  type PullRequest,
  type PullRequestNumber,
  type RemoteStack,
} from "../../../clients/github/types";
import { registrationFor } from "./plan";

export class SeveralStacks extends Schema.TaggedError<
  SeveralStacks,
  { readonly brand: unique symbol }
>()("SeveralStacks", { message: Schema.String }) {}

export const unmergedOf = (stack: Option.Option<RemoteStack>): readonly PullRequestNumber[] =>
  Option.match(stack, { onNone: () => [], onSome: ({ unmerged }) => unmerged });

/**
 * Fails where the pull requests are in several stacks, since taking one out of another stack
 * would dissolve a stack that submit doesn't own.
 */
export const stackContaining = (
  pullRequests: readonly PullRequest[],
): Effect.Effect<Option.Option<RemoteStack>, GitHubFailed | SeveralStacks, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const stacked = EffectArray.filter(pullRequests, ({ stack }) => Option.isSome(stack));
    const oneOfEach = EffectArray.dedupeWith(stacked, (a, b) => Equal.equals(a.stack, b.stack));
    const found = yield* Effect.forEach(oneOfEach, ({ number }) => github.stackOf(number), {
      concurrency: "unbounded",
    });
    const stacks = EffectArray.getSomes(found);
    const [bottom, ...others] = stacks;
    if (bottom !== undefined && others.length > 0) {
      const listed = EffectArray.map(
        stacks,
        ({ number, unmerged }) => `#${number} (${numbered(unmerged)})`,
      );
      return yield* SeveralStacks.make({
        message: `the pull requests are in GitHub stacks ${EffectArray.join(listed, ", ")}, and submit won't take a pull request out of another stack; to keep #${bottom.number}, which holds the bottom one, run ${EffectArray.join(
          EffectArray.map(others, ({ number }) => `\`jj gh dissolve ${number}\``),
          " and ",
        )}, then submit again`,
      });
    }
    return Option.fromNullishOr(stacks[0]);
  });

/**
 * Makes the pull requests, bottom to top, one GitHub stack's unmerged part. Returns that stack, or
 * none for a single pull request.
 */
export const register = (
  remaining: Option.Option<RemoteStack>,
  pullRequests: readonly PullRequestNumber[],
): Effect.Effect<Option.Option<RemoteStack>, GitHubFailed, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    return yield* Match.value(registrationFor(remaining, pullRequests)).pipe(
      Match.tag("Unchanged", () => Effect.succeed(remaining)),
      Match.tag("Append", ({ pullRequests: added, stack }) =>
        github
          .addToStack(stack, added)
          .pipe(
            Effect.andThen(
              Console.error(
                `added ${EffectArray.join(EffectArray.map(added, String), ", ")} to stack #${stack}`,
              ),
            ),
            Effect.as(Option.some({ number: stack, unmerged: pullRequests })),
          ),
      ),
      Match.tag("Create", ({ pullRequests: all }) =>
        github.createStack(all).pipe(
          Effect.tap((stack) => Console.error(`registered stack #${stack}`)),
          Effect.map((stack) => Option.some({ number: stack, unmerged: all })),
        ),
      ),
      Match.exhaustive,
    );
  });
