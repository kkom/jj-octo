import { Effect, Schedule } from "effect";
import { HttpClientRequest } from "effect/http";

import type { GitHubFailed } from "./failure";
import { bodyOf } from "./openapi";
import type { Requests } from "./requests";
import { CreatedStack } from "./responses";
import type { PullRequestNumber, StackNumber } from "./types";

export interface StackWrites {
  readonly addToStack: (
    stack: StackNumber,
    pullRequests: readonly PullRequestNumber[],
  ) => Effect.Effect<void, GitHubFailed>;
  readonly createStack: (
    pullRequests: readonly PullRequestNumber[],
  ) => Effect.Effect<StackNumber, GitHubFailed>;
  /** The stack's pull requests stay open. */
  readonly unstack: (stack: StackNumber) => Effect.Effect<void, GitHubFailed>;
}

/**
 * Sends the request again, for up to 20 seconds, while GitHub is still making an earlier change to
 * the stack.
 */
export const onceStackSettles = <A, R>(
  request: Effect.Effect<A, GitHubFailed, R>,
): Effect.Effect<A, GitHubFailed, R> =>
  Effect.retry(request, {
    schedule: Schedule.spaced("2 seconds"),
    times: 10,
    while: ({ status }) => status === 409,
  });

export const stackWrites = (
  { json, send }: Requests,
  repo: (path: string) => string,
): StackWrites => ({
  addToStack: (stack, pullRequests) =>
    send(
      HttpClientRequest.post(repo(`/stacks/${stack}/add`)).pipe(
        bodyOf<"pull-request-stacks/add">({ pull_requests: [...pullRequests] }),
      ),
    ).pipe(onceStackSettles, Effect.asVoid),
  createStack: (pullRequests) =>
    json(CreatedStack)(
      HttpClientRequest.post(repo("/stacks")).pipe(
        bodyOf<"pull-request-stacks/create">({ pull_requests: [...pullRequests] }),
      ),
    ).pipe(
      onceStackSettles,
      Effect.map(({ number }) => number),
    ),
  unstack: (stack) =>
    send(HttpClientRequest.post(repo(`/stacks/${stack}/unstack`))).pipe(
      onceStackSettles,
      Effect.asVoid,
    ),
});
