import { expect } from "bun:test";

import { Effect, Fiber } from "effect";
import { TestClock, TestConsole } from "effect/testing";

import { fakeGitHub, gitHubCalls, setUpGitHub } from "../../testing/fake-github";
import { layer } from "../../testing/it-effect";
import { cancelPullRequestRuns } from "./cancel-runs";

const change = {
  bookmark: "a",
  changeId: "change-a",
  commitId: "commit-a",
  conflict: false,
  description: "Change a",
  label: "change-a Change a",
};

layer(fakeGitHub)("cancelPullRequestRuns", (it) => {
  it("cancels each run once, including those GitHub lists up to 20 seconds later", () =>
    Effect.gen(function* () {
      yield* setUpGitHub({
        runs: {
          [change.commitId]: [
            { branch: "a", completed: false, id: "1" },
            { branch: "a", completed: false, id: "2", listedFrom: 8000 },
            { branch: "a", completed: false, id: "3", listedFrom: 20_000 },
          ],
        },
      });
      const fiber = yield* Effect.forkChild(cancelPullRequestRuns([change]));
      yield* TestClock.adjust("20 seconds");
      yield* Fiber.join(fiber);
      expect({
        calls: yield* gitHubCalls,
        printed: yield* TestConsole.errorLines,
      }).toStrictEqual({
        calls: ["cancel run 1", "cancel run 2", "cancel run 3"],
        printed: [
          "looking for the merged pull requests' unfinished workflow runs for 20 seconds",
          "cancelled 3 workflow runs of the merged pull requests",
        ],
      });
    }));
});
