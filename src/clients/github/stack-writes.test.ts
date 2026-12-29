import { expect } from "bun:test";

import { Effect } from "effect";

import { withEnvironment } from "../../testing/environment";
import { callGitHub, gitHubThroughProxy } from "../../testing/github-client";
import { Reply } from "../../testing/intercepting-proxy";
import { advancingClock, layer } from "../../testing/it-effect";
import type { GitHub } from "./client";
import { PullRequestNumberSchema, StackNumberSchema } from "./types";

layer(gitHubThroughProxy)("changing a stack", (it) => {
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
            : { number: 9 };
        }, change),
        2,
      );
      expect(outcome).toStrictEqual({ requests: [request, request, request], result: undefined });
    }),
  );
});
