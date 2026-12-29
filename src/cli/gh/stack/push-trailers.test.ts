import { describe, expect } from "bun:test";

import { Effect, Layer, Option } from "effect";

import { GitHub } from "../../../clients/github/client";
import { StackNumberSchema } from "../../../clients/github/types";
import { fakeGitHub, gitHubCalls, setUpPullRequestsABWithA } from "../../../testing/fake-github";
import { layer } from "../../../testing/it-effect";
import { openPullRequest } from "../../../testing/pull-requests";
import { pushedStack, ScratchRepository } from "../../../testing/scratch-repository";
import { describeAInParagraphs, submitting } from "../../../testing/submit";

layer(Layer.merge(pushedStack("a", "b"), fakeGitHub))("submit", (it) => {
  describe("descriptions with trailers", () => {
    const trailers = "Co-Authored-By: A Person <a@example.com>\nReviewed-By: Another\n  Person";

    it("sends a description without its trailers", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        const github = yield* GitHub;
        yield* describeAInParagraphs;
        yield* repository.jj("describe", "-r", "a", "-m", `a better\n\nfirst\n\n${trailers}`);
        yield* setUpPullRequestsABWithA("a", "first\n\nsecond");
        yield* submitting();
        expect({
          calls: yield* gitHubCalls,
          pullRequest: yield* github.openPullRequest("a"),
        }).toStrictEqual({
          calls: ["describe #1 as a better"],
          pullRequest: Option.some({
            ...openPullRequest("main", 1, "a better"),
            body: "first",
            stack: Option.some(StackNumberSchema.make(7)),
          }),
        });
      }));

    it("leaves a pull request alone where only the change's trailers changed", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* describeAInParagraphs;
        yield* repository.jj("describe", "-r", "a", "-m", `a\n\nfirst\n\nsecond\n\n${trailers}`);
        yield* setUpPullRequestsABWithA("a", "first\n\nsecond");
        yield* submitting();
        const calls = yield* gitHubCalls;
        expect(calls).toStrictEqual([]);
      }));

    it("keeps the change's trailers when it writes GitHub's edit into the change", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.jj("describe", "-r", "a", "-m", `a\n\nfirst\n\nsecond\n\n${trailers}`);
        yield* repository.jj("git", "push", "--bookmark", "a", "--bookmark", "b");
        yield* setUpPullRequestsABWithA("a", "first\n\nsecond, reworded");
        yield* submitting();
        expect({
          calls: yield* gitHubCalls,
          describedA: yield* repository.description("a"),
        }).toStrictEqual({
          calls: [],
          describedA: `a\n\nfirst\n\nsecond, reworded\n\n${trailers}`,
        });
      }));
  });
});
