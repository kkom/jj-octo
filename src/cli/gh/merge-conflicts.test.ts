import { expect } from "bun:test";

import { Effect, Layer } from "effect";
import { TestConsole } from "effect/testing";

import { moveTrunkOnGitHub, squashMergeOnGitHub } from "../../testing/branch-changes";
import { conflictWithTrunk } from "../../testing/conflicts";
import {
  fakeGitHub,
  gitHubCalls,
  setUpPullRequestsAB,
  setUpPullRequestsABC,
} from "../../testing/fake-github";
import { layer } from "../../testing/it-effect";
import { merging } from "../../testing/merge";
import { pushedStack, ScratchRepository } from "../../testing/scratch-repository";
import { NotAStack } from "./stack/changes";

layer(Layer.merge(pushedStack("a", "b"), fakeGitHub))(
  "merge, where changes have conflicts",
  (it) => {
    it("rebases the rest of the stack even where it conflicts with the trunk", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        const pushedBranches = yield* repository.branches;
        const pushedB = pushedBranches["b"];
        yield* setUpPullRequestsAB({
          onMerge: () =>
            Effect.gen(function* () {
              yield* squashMergeOnGitHub("a");
              yield* moveTrunkOnGitHub("b.txt");
            }),
          stacks: [],
        });
        yield* merging("a");
        const branches = yield* repository.branches;
        expect({
          branchB: branches["b"],
          conflicted: yield* repository.conflicted,
          log: yield* repository.log,
          stderr: yield* TestConsole.errorLines,
          stdout: yield* TestConsole.logLines,
        }).toStrictEqual({
          branchB: pushedB,
          conflicted: yield* repository.labels("@", "b"),
          log: ["b [b]"],
          stderr: [
            "merging #1",
            "merged up to #1",
            "abandoned the changes whose pull requests merged: a",
          ],
          stdout: [],
        });
      }));
  },
);

layer(Layer.merge(pushedStack("a", "b", "c"), fakeGitHub))(
  "merge, where changes have conflicts, with three changes",
  (it) => {
    it("merges a change and the ones below it where a change above has conflicts", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* conflictWithTrunk("c", { pushed: ["a", "b"] });
        yield* setUpPullRequestsABC({
          onMerge: () => squashMergeOnGitHub("b", { below: ["a"] }),
        });
        const pushedBranches = yield* repository.branches;
        const pushedC = pushedBranches["c"];
        yield* merging("b");
        const branches = yield* repository.branches;
        expect({
          branchC: branches["c"],
          calls: yield* gitHubCalls,
          log: yield* repository.log,
          stderr: yield* TestConsole.errorLines,
          stdout: yield* TestConsole.logLines,
        }).toStrictEqual({
          branchC: pushedC,
          calls: ["merge the stack up to #2"],
          log: ["c [c]"],
          stderr: [
            "merging #1, #2",
            "merged up to #2",
            "abandoned the changes whose pull requests merged: a, b",
          ],
          stdout: [],
        });
      }));

    it("fails before merging where the change named has conflicts", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* conflictWithTrunk("b", { pushed: ["a"] });
        yield* setUpPullRequestsABC({
          onMerge: () => squashMergeOnGitHub("b", { below: ["a"] }),
        });
        const failure = yield* Effect.flip(merging("b"));
        const labels = yield* repository.labels("b");
        expect({ calls: yield* gitHubCalls, failure }).toStrictEqual({
          calls: [],
          failure: NotAStack.make({ message: `resolve the conflicts first:\n${labels}` }),
        });
      }));
  },
);
