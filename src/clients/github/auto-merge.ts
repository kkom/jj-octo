import { Effect, Option, Schema, String as EffectString } from "effect";
import { HttpClientRequest } from "effect/http";

import { claudeCodeCloudSession } from "../../settings";
import { DisableAutoMerge, EnableAutoMerge } from "./documents";
import type { GitHubFailed } from "./failure";
import { mutatePullRequest } from "./pull-request-mutation";
import type { Requests } from "./requests";
import { PullRequestAutoMerge } from "./responses";
import { onceStackSettles } from "./stack-writes";
import type { MergeMethod, PullRequestNumber } from "./types";

export interface AutoMergeRequests {
  /**
   * The method auto-merge merges with, where the pull request is open and it's on for that one, not
   * only for one above in its stack.
   */
  readonly autoMergeOf: (
    pullRequest: PullRequestNumber,
  ) => Effect.Effect<Option.Option<MergeMethod>, GitHubFailed>;
  /** Turns it off for the pull request it's on for. In a stack, that covers those below too. */
  readonly disableAutoMerge: (pullRequest: PullRequestNumber) => Effect.Effect<void, GitHubFailed>;
  /**
   * Turns auto-merge on, with GitHub's default commit message. In a stack, it covers the pull
   * request and those below it, which then merge together. There it always fails in a Claude Code
   * cloud session, whose GitHub proxy doesn't send `includeStack`.
   */
  readonly enableAutoMerge: (
    pullRequest: PullRequestNumber,
    method: MergeMethod,
  ) => Effect.Effect<void, GitHubFailed>;
}

/**
 * Turns auto-merge on and off through GraphQL. In a Claude Code cloud session, whose GitHub proxy
 * rejects GraphQL, it uses the proxy's own route.
 */
export const autoMergeRequests = (
  requests: Requests,
  repo: (path: string) => string,
): AutoMergeRequests => ({
  autoMergeOf: (pullRequest) =>
    requests
      .json(PullRequestAutoMerge)(HttpClientRequest.get(repo(`/pulls/${pullRequest}`)))
      .pipe(
        // GitHub still shows auto-merge on a pull request it merged.
        Effect.map(({ auto_merge, state }) =>
          state === "open" ? Option.fromNullishOr(auto_merge?.merge_method) : Option.none(),
        ),
      ),
  disableAutoMerge: (pullRequest) =>
    Effect.gen(function* () {
      const pullPath = repo(`/pulls/${pullRequest}`);
      if (yield* claudeCodeCloudSession) {
        yield* onceStackSettles(
          requests.send(HttpClientRequest.delete(`${pullPath}/ccr/auto_merge`)),
        );
        return;
      }
      yield* mutatePullRequest(requests, pullPath, {
        data: Schema.Unknown,
        document: DisableAutoMerge,
        doing: `turning auto-merge off for #${pullRequest}`,
        variables: ({ inStack, pullRequestId }) => ({
          includeStack: inStack,
          pullRequestId,
        }),
      });
    }),
  enableAutoMerge: (pullRequest, method) =>
    Effect.gen(function* () {
      const pullPath = repo(`/pulls/${pullRequest}`);
      if (yield* claudeCodeCloudSession) {
        yield* onceStackSettles(
          requests.send(
            HttpClientRequest.put(`${pullPath}/ccr/auto_merge`).pipe(
              HttpClientRequest.bodyJsonUnsafe({ merge_method: method }),
            ),
          ),
        );
        return;
      }
      yield* mutatePullRequest(requests, pullPath, {
        data: Schema.Unknown,
        document: EnableAutoMerge,
        doing: `turning auto-merge on for #${pullRequest}`,
        variables: ({ inStack, pullRequestId }) => ({
          includeStack: inStack,
          mergeMethod: EffectString.toUpperCase(method),
          pullRequestId,
        }),
      });
    }),
});
