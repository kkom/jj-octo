import { expect } from "bun:test";

import { Effect, Result } from "effect";

import { withEnvironment } from "../../testing/environment";
import { callGitHub, gitHubThroughProxy } from "../../testing/github-client";
import { Reply } from "../../testing/intercepting-proxy";
import { advancingClock, layer } from "../../testing/it-effect";
import type { GitHub } from "./client";
import { GitHubFailed } from "./failure";
import { PullRequestNumberSchema, StackNumberSchema } from "./types";

// What dissolving stack #9 gives where GitHub answers with `response`.
const dissolving = (response: unknown) =>
  callGitHub(
    () => response,
    (github) => Effect.result(github.unstack(StackNumberSchema.make(9))),
  ).pipe(Effect.map(({ result }) => result));

const closed = { number: 1, state: "closed" };

layer(gitHubThroughProxy)("changing a stack", (it) => {
  it.each([
    { kept: "nothing", response: new Reply(204, null) },
    { kept: "only merged and closed pull requests", response: { pull_requests: [closed] } },
  ])("dissolves a stack where GitHub keeps $kept", ({ response }) =>
    Effect.gen(function* () {
      const result = yield* dissolving(response);
      expect(result).toStrictEqual(Result.void);
    }),
  );

  it("fails where GitHub keeps an open pull request in the stack it dissolves", () =>
    Effect.gen(function* () {
      const result = yield* dissolving({ pull_requests: [closed, { number: 2, state: "open" }] });
      expect(result).toStrictEqual(
        Result.fail(
          GitHubFailed.make({
            message:
              "GitHub kept #2 in stack #9, as it does with a pull request that's queued for merge",
          }),
        ),
      );
    }));

  it.each([
    {
      change: (github: GitHub["Service"]) =>
        github.addToStack(StackNumberSchema.make(9), [PullRequestNumberSchema.make(7)]),
      request: "POST api.github.com/repos/owner/name/stacks/9/add",
    },
    {
      change: (github: GitHub["Service"]) => github.unstack(StackNumberSchema.make(9)),
      request: "POST api.github.com/repos/owner/name/stacks/9/unstack",
    },
    {
      change: (github: GitHub["Service"]) =>
        Effect.asVoid(github.createStack([PullRequestNumberSchema.make(7)])),
      request: "POST api.github.com/repos/owner/name/stacks",
    },
    {
      change: (github: GitHub["Service"]) => github.setBase(PullRequestNumberSchema.make(7), "a"),
      request: "PATCH api.github.com/repos/owner/name/pulls/7",
    },
    {
      change: (github: GitHub["Service"]) =>
        github
          .enableAutoMerge(PullRequestNumberSchema.make(7), "squash")
          .pipe(withEnvironment({ CLAUDE_CODE_REMOTE: "true" })),
      request: "PUT api.github.com/repos/owner/name/pulls/7/ccr/auto_merge",
    },
    {
      change: (github: GitHub["Service"]) =>
        github
          .disableAutoMerge(PullRequestNumberSchema.make(7))
          .pipe(withEnvironment({ CLAUDE_CODE_REMOTE: "true" })),
      request: "DELETE api.github.com/repos/owner/name/pulls/7/ccr/auto_merge",
    },
    {
      change: (github: GitHub["Service"]) =>
        github
          .markReadyForReview(PullRequestNumberSchema.make(7))
          .pipe(withEnvironment({ CLAUDE_CODE_REMOTE: "true" })),
      request: "POST api.github.com/repos/owner/name/pulls/7/ccr/ready_for_review",
    },
  ])("sends $request again while GitHub is still changing the stack", ({ change, request }) =>
    Effect.gen(function* () {
      let requested = 0;
      const outcome = yield* advancingClock(
        callGitHub(() => {
          requested += 1;
          return requested < 3
            ? new Reply(409, { message: "Stack is currently being modified" })
            : { number: 9, pull_requests: [] };
        }, change),
        2,
      );
      expect(outcome).toStrictEqual({ requests: [request, request, request], result: undefined });
    }),
  );
});
