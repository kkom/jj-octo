import { expect } from "bun:test";

import { Effect, Option, Result } from "effect";

import { withEnvironment } from "../../testing/environment";
import { bodiesSent, callGitHub, gitHubThroughProxy } from "../../testing/github-client";
import { Reply } from "../../testing/intercepting-proxy";
import { advancingClock, layer } from "../../testing/it-effect";
import type { GitHub } from "./client";
import { DisableAutoMerge, EnableAutoMerge } from "./documents";
import { GitHubFailed } from "./failure";
import { type MergeMethod, PullRequestNumberSchema } from "./types";

const seven = PullRequestNumberSchema.make(7);
const PULL = "api.github.com/repos/owner/name/pulls/7";
const graphqlRequests = [`GET ${PULL}`, "POST api.github.com/graphql"];

const enable = (github: GitHub["Service"]) => github.enableAutoMerge(seven, "squash");
const disable = (github: GitHub["Service"]) => github.disableAutoMerge(seven);

// Runs `use` where GitHub's GraphQL API gives `answers` in turn.
const changing = (
  use: typeof enable,
  { answers, stack = null }: { readonly answers: readonly unknown[]; readonly stack?: unknown },
) => {
  let mutations = 0;
  return callGitHub(
    ({ path }) => {
      if (path !== "/graphql") {
        return { node_id: "PR_seven", stack };
      }
      mutations += 1;
      return answers[mutations - 1];
    },
    (github) => Effect.result(use(github)),
  );
};

const on: Option.Option<MergeMethod> = Option.some("squash");
const off: Option.Option<MergeMethod> = Option.none();
const squash = { merge_method: "squash" };
const enabled = { data: { enablePullRequestAutoMerge: { pullRequest: { number: 7 } } } };
const disabled = { data: { disablePullRequestAutoMerge: { pullRequest: { number: 7 } } } };
const refused = (message: string) => ({ data: null, errors: [{ message }] });

layer(gitHubThroughProxy)("auto-merge", (it) => {
  it.each([
    { answer: { auto_merge: squash, state: "open" }, name: "on", result: on },
    { answer: { auto_merge: null, state: "open" }, name: "off", result: off },
    { answer: { auto_merge: squash, state: "closed" }, name: "merged", result: off },
  ])("reads the method of a pull request: $name", ({ answer, result }) =>
    Effect.gen(function* () {
      const outcome = yield* callGitHub(
        () => answer,
        (github) => github.autoMergeOf(seven),
      );
      expect(outcome).toStrictEqual({ requests: [`GET ${PULL}`], result });
    }),
  );

  it.each([
    { includeStack: true, name: "in a stack, with those below it", stack: { number: 9 } },
    { includeStack: false, name: "outside a stack", stack: null },
  ])("turns on for a pull request $name", ({ includeStack, stack }) =>
    Effect.gen(function* () {
      const outcome = yield* changing(enable, { answers: [enabled], stack });
      const bodies = yield* bodiesSent("/graphql");
      expect({ ...outcome, bodies }).toStrictEqual({
        bodies: [
          {
            query: EnableAutoMerge.toString(),
            variables: { includeStack, mergeMethod: "SQUASH", pullRequestId: "PR_seven" },
          },
        ],
        requests: graphqlRequests,
        result: Result.void,
      });
    }),
  );

  it("turns off for a pull request", () =>
    Effect.gen(function* () {
      const outcome = yield* changing(disable, { answers: [disabled] });
      const bodies = yield* bodiesSent("/graphql");
      expect({ ...outcome, bodies }).toStrictEqual({
        bodies: [
          {
            query: DisableAutoMerge.toString(),
            variables: { includeStack: false, pullRequestId: "PR_seven" },
          },
        ],
        requests: graphqlRequests,
        result: Result.void,
      });
    }));

  it("sends the mutation again while GitHub is still changing the stack", () =>
    Effect.gen(function* () {
      const busy = refused("Another stack operation is in progress.");
      const outcome = yield* advancingClock(
        changing(enable, { answers: [busy, busy, enabled], stack: { number: 9 } }),
        2,
      );
      expect(outcome).toStrictEqual({
        requests: [...graphqlRequests, ...graphqlRequests.slice(1), ...graphqlRequests.slice(1)],
        result: Result.void,
      });
    }));

  it("fails at once with any other error", () =>
    Effect.gen(function* () {
      const outcome = yield* changing(enable, {
        answers: [refused("Pull request is in clean status")],
      });
      expect(outcome).toStrictEqual({
        requests: graphqlRequests,
        result: Result.fail(
          GitHubFailed.make({
            message: "turning auto-merge on for #7 failed: Pull request is in clean status",
          }),
        ),
      });
    }));

  it("uses the GitHub proxy's own route in a Claude Code cloud session", () =>
    Effect.gen(function* () {
      const { requests } = yield* callGitHub(
        () => ({}),
        (github) =>
          disable(github).pipe(
            Effect.andThen(enable(github)),
            withEnvironment({ CLAUDE_CODE_REMOTE: "true" }),
          ),
      );
      expect(requests).toStrictEqual([
        `DELETE ${PULL}/ccr/auto_merge`,
        `PUT ${PULL}/ccr/auto_merge`,
      ]);
    }));

  it("fails in a stack in a Claude Code cloud session, with GitHub's words", () =>
    Effect.gen(function* () {
      const message = "Auto-merge is not supported for stacked pull requests.";
      const { result } = yield* callGitHub(
        () => new Reply(422, { message }),
        (github) =>
          Effect.flip(enable(github)).pipe(withEnvironment({ CLAUDE_CODE_REMOTE: "true" })),
      );
      expect(result).toStrictEqual(
        GitHubFailed.make({
          message: `PUT /repos/owner/name/pulls/7/ccr/auto_merge returned 422: {"message":"${message}"}`,
          status: 422,
        }),
      );
    }));
});
