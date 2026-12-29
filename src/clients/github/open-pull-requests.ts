import { Array as EffectArray, Effect, Option } from "effect";
import { HttpClientRequest } from "effect/http";

import type { GitHubFailed } from "./failure";
import type { Repository } from "./repository";
import type { Requests } from "./requests";
import { PullRequests, StackPullRequests } from "./responses";
import type { OpenPullRequest, PullRequest, StackNumber } from "./types";

export interface OpenPullRequestReads {
  readonly openPullRequest: (
    branch: string,
  ) => Effect.Effect<Option.Option<PullRequest>, GitHubFailed>;
  /**
   * Each branch's open pull request, in the branches' order. Reads the first branch's, then the
   * others from its stack in one request, and each that the stack lacks on its own.
   */
  readonly openPullRequestsFrom: (
    branches: readonly string[],
  ) => Effect.Effect<readonly Option.Option<OpenPullRequest>[], GitHubFailed>;
}

type Listed = (typeof PullRequests.Type)[number];

const openPullRequestOf = ({
  base,
  draft,
  head,
  number,
}: Pick<Listed, "base" | "draft" | "head" | "number">): OpenPullRequest => ({
  base: base.ref,
  draft: draft ?? false,
  head: head.sha,
  number,
});

export const openPullRequestReads = (
  { json }: Requests,
  { owner }: Repository,
  repo: (path: string) => string,
): OpenPullRequestReads => {
  const openFrom = (branch: string) =>
    json(PullRequests)(
      HttpClientRequest.get(repo("/pulls"), {
        urlParams: { head: `${owner}:${branch}`, state: "open" },
      }),
    ).pipe(Effect.map((found) => Option.fromNullishOr(found[0])));

  const openInStack = (stack: StackNumber) =>
    json(StackPullRequests)(HttpClientRequest.get(repo(`/stacks/${stack}`))).pipe(
      Effect.map(({ pull_requests: listed }) =>
        EffectArray.filter(listed, ({ state }) => state === "open"),
      ),
    );

  return {
    openPullRequest: (branch) =>
      openFrom(branch).pipe(
        Effect.map(
          Option.map((listed) => ({
            ...openPullRequestOf(listed),
            autoMerge: Option.fromNullishOr(listed.auto_merge?.merge_method),
            body: listed.body ?? "",
            stack: Option.fromNullishOr(listed.stack?.number),
            title: listed.title,
          })),
        ),
      ),
    openPullRequestsFrom: (branches) =>
      Effect.gen(function* () {
        const [first, ...others] = branches;
        if (first === undefined) {
          return [];
        }
        const lowest = yield* openFrom(first);
        const stack = Option.flatMapNullishOr(lowest, (listed) => listed.stack?.number);
        const stacked =
          Option.isSome(stack) && others.length > 0 ? yield* openInStack(stack.value) : [];
        const rest = yield* Effect.forEach(
          others,
          (branch) =>
            Option.match(
              EffectArray.findFirst(stacked, ({ head }) => head.ref === branch),
              {
                onNone: () => Effect.map(openFrom(branch), Option.map(openPullRequestOf)),
                onSome: (listed) => Effect.succeedSome(openPullRequestOf(listed)),
              },
            ),
          { concurrency: "unbounded" },
        );
        return [Option.map(lowest, openPullRequestOf), ...rest];
      }),
  };
};
