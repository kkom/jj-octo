import { Array as EffectArray, Effect, Schedule, String as EffectString } from "effect";
import { HttpClientRequest } from "effect/http";

import { GitHubFailed } from "./failure";
import { bodyOf } from "./openapi";
import { decodeBody, type Requests } from "./requests";
import { CreatedStack, KeptStack } from "./responses";
import { numbered, type PullRequestNumber, type StackNumber } from "./types";

export interface StackWrites {
  readonly addToStack: (
    stack: StackNumber,
    pullRequests: readonly PullRequestNumber[],
  ) => Effect.Effect<void, GitHubFailed>;
  readonly createStack: (
    pullRequests: readonly PullRequestNumber[],
  ) => Effect.Effect<StackNumber, GitHubFailed>;
  /** The stack's pull requests stay open. Fails where GitHub keeps an open one in the stack. */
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
    // REST says so with the status, and GraphQL in the message.
    while: ({ message, status }) =>
      status === 409 || EffectString.includes("stack operation is in progress")(message),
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
    Effect.gen(function* () {
      const request = HttpClientRequest.post(repo(`/stacks/${stack}/unstack`));
      const response = yield* onceStackSettles(send(request));
      if (response.status === 204) {
        return;
      }
      // GitHub answers with what it kept of the stack, such as the merged pull requests.
      const { pull_requests: kept } = yield* decodeBody(KeptStack, request, response);
      const open = EffectArray.filter(kept, ({ state }) => state === "open");
      if (open.length > 0) {
        return yield* GitHubFailed.make({
          message: `GitHub kept ${numbered(EffectArray.map(open, ({ number }) => number))} in stack #${stack}, as it does with a pull request that's queued for merge`,
        });
      }
    }),
});
