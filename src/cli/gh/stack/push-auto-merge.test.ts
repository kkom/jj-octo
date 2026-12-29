import { expect } from "bun:test";

import { Effect, Layer } from "effect";

import { autoMerging, callsAndPrinted } from "../../../testing/auto-merge";
import { withEnvironment } from "../../../testing/environment";
import {
  fakeGitHub,
  gitHubCalls,
  setUpGitHub,
  setUpPullRequestsAB,
} from "../../../testing/fake-github";
import { layer } from "../../../testing/it-effect";
import { openPullRequest, openPullRequestsABC, stackOf } from "../../../testing/pull-requests";
import { ScratchRepository, scratchRepository } from "../../../testing/scratch-repository";
import { submitting } from "../../../testing/submit";
import { CLOSED_COMMENT } from "./abandoned";
import { STILL_OFF } from "./auto-merge";

const { a, b, c } = openPullRequestsABC;

layer(Layer.merge(scratchRepository, fakeGitHub))("submit's auto-merge", (it) => {
  it("turns auto-merge off to register a stack on a pull request that has it, then on again", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b");
      yield* setUpGitHub({ open: { a: autoMerging(a) } });
      yield* submitting();
      const result = yield* callsAndPrinted;
      expect(result).toStrictEqual({
        calls: [
          "auto-merge off for #1",
          "open b on a as a draft",
          "create stack 1,99",
          "auto-merge on for #1 and those below by squash",
        ],
        printed: [
          "turned auto-merge off for #1 while the stack changes",
          "opened #99 for b",
          "registered stack #8",
          "turned auto-merge on again for #1",
        ],
      });
    }));

  it("says that auto-merge is still off in a Claude Code cloud session", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b");
      yield* setUpGitHub({ open: { a: autoMerging(a) } });
      yield* submitting().pipe(withEnvironment({ CLAUDE_CODE_REMOTE: "true" }));
      const result = yield* callsAndPrinted;
      expect(result).toStrictEqual({
        calls: ["auto-merge off for #1", "open b on a as a draft", "create stack 1,99"],
        printed: [
          "turned auto-merge off for #1 while the stack changes",
          "opened #99 for b",
          "registered stack #8",
          `${STILL_OFF}\n#1: turning auto-merge on for #1 returned 422`,
        ],
      });
    }));

  // GitHub would merge #1 into `z` as soon as `z` is its base.
  it("leaves auto-merge off for a pull request moved onto a new one", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("z", "a");
      yield* setUpGitHub({ open: { a: autoMerging(a) } });
      yield* submitting();
      const result = yield* callsAndPrinted;
      expect(result).toStrictEqual({
        calls: [
          "auto-merge off for #1",
          "open z on main as a draft",
          "base #1 → z",
          "create stack 99,1",
        ],
        printed: [
          "turned auto-merge off for #1 while the stack changes",
          "opened #99 for z",
          "registered stack #8",
          `${STILL_OFF}\n#1: it would also merge a pull request below that had it off`,
        ],
      });
    }));

  it("leaves auto-merge on for a stack that it adds a pull request to", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* setUpGitHub({
        open: { a: { ...a, draft: false }, b: autoMerging(b) },
        stacks: stackOf(1, 2),
      });
      yield* submitting();
      const result = yield* callsAndPrinted;
      expect(result).toStrictEqual({
        calls: ["open c on b as a draft", "add 99 to #7"],
        printed: ["opened #99 for c", "added 99 to stack #7"],
      });
    }));

  // #3 was on the trunk by itself, and its change moved onto a stack that auto-merge covers.
  it("extends a stack's auto-merge to a pull request moved onto it that had its own", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* setUpGitHub({
        open: {
          a: { ...a, draft: false },
          b: autoMerging(b),
          c: autoMerging(openPullRequest("main", 3, "c")),
        },
        stacks: stackOf(1, 2),
      });
      yield* submitting();
      const result = yield* callsAndPrinted;
      expect(result).toStrictEqual({
        calls: [
          "auto-merge off for #3",
          "unstack #7",
          "base #3 → b",
          "create stack 1,2,3",
          "auto-merge on for #3 and those below by squash",
        ],
        printed: [
          "turned auto-merge off for #3 while the stack changes",
          "dissolved stack #7",
          "registered stack #8",
          "turned auto-merge on again for #1, #2, #3",
        ],
      });
    }));

  // GitHub hasn't merged #3 into `b`, as where that branch has merge requirements too.
  it("extends a stack's auto-merge to a pull request added to it that had its own", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* setUpGitHub({
        open: {
          a: { ...a, draft: false },
          b: autoMerging(b),
          c: autoMerging(c),
        },
        stacks: stackOf(1, 2),
      });
      yield* submitting();
      const result = yield* callsAndPrinted;
      expect(result).toStrictEqual({
        calls: [
          "auto-merge off for #3",
          "add 3 to #7",
          "auto-merge on for #3 and those below by squash",
        ],
        printed: [
          "turned auto-merge off for #3 while the stack changes",
          "added 3 to stack #7",
          "turned auto-merge on again for #1, #2, #3",
        ],
      });
    }));

  // Auto-merge on #2 covers #1. The reorder puts #3, which it doesn't cover, between them.
  it("keeps auto-merge only for the pull requests below the first it didn't cover", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "c", "b");
      yield* setUpGitHub({
        open: { a: { ...a, draft: false }, b: autoMerging(b), c },
        stacks: stackOf(1, 2, 3),
      });
      yield* submitting();
      const result = yield* callsAndPrinted;
      expect(result).toStrictEqual({
        calls: [
          "unstack #7",
          "base #3 → main",
          "base #2 → main",
          "base #3 → a",
          "base #2 → c",
          "create stack 1,3,2",
          "auto-merge on for #1 and those below by squash",
        ],
        printed: [
          "dissolved stack #7",
          "registered stack #8",
          "turned auto-merge on again for #1",
          `${STILL_OFF}\n#2: it would also merge a pull request below that had it off`,
        ],
      });
    }));

  // Auto-merge on #3 covers all three. The submit stops at `b`, below #3.
  it("says that auto-merge is off for a pull request above the submitted ones", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "z", "b", "c");
      yield* setUpGitHub({
        open: { a: { ...a, draft: false }, b: { ...b, draft: false }, c: autoMerging(c) },
        stacks: stackOf(1, 2, 3),
      });
      yield* submitting({ revision: "b" });
      const result = yield* callsAndPrinted;
      expect(result).toStrictEqual({
        calls: [
          "unstack #7",
          "base #2 → main",
          "open z on a as a draft",
          "base #2 → z",
          "create stack 1,99,2",
          "auto-merge on for #1 and those below by squash",
        ],
        printed: [
          "dissolved stack #7",
          "opened #99 for z",
          "registered stack #8",
          "turned auto-merge on again for #1",
          `${STILL_OFF}\n#2: it would also merge a pull request below that had it off\n#3: it isn't in the submitted stack`,
        ],
      });
    }));

  // Auto-merge on #3 covered #1 and #2, and closing #3 turns it off.
  it("turns auto-merge on for the pull requests below an abandoned change that had it", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* repository.jj("git", "push", "--all");
      yield* repository.jj("abandon", "c");
      yield* setUpGitHub({
        open: { a: { ...a, draft: false }, b: { ...b, draft: false }, c: autoMerging(c) },
        stacks: stackOf(1, 2, 3),
      });
      yield* submitting({ revision: "b" });
      const calls = yield* gitHubCalls;
      expect(calls).toStrictEqual([
        "close #3",
        `comment on #3: ${CLOSED_COMMENT}`,
        "auto-merge on for #2 and those below by squash",
      ]);
    }));

  // GitHub could merge #2, with the commits of `a`, between the base change and the push.
  it("turns auto-merge off while it moves a pull request outside a stack to the trunk", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("b");
      yield* setUpGitHub({ open: { b: autoMerging(b) } });
      yield* submitting();
      const calls = yield* gitHubCalls;
      expect(calls).toStrictEqual([
        "auto-merge off for #2",
        "base #2 → main",
        "auto-merge on for #2 by squash",
      ]);
    }));

  it("leaves auto-merge on for a pull request that stays outside a stack", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a");
      yield* setUpGitHub({ open: { a: autoMerging(a) } });
      yield* submitting();
      const result = yield* callsAndPrinted;
      expect(result).toStrictEqual({ calls: [], printed: [] });
    }));

  it("prints nothing about auto-merge for a stack without it", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b");
      yield* setUpPullRequestsAB();
      yield* submitting();
      const result = yield* callsAndPrinted;
      expect(result).toStrictEqual({ calls: [], printed: [] });
    }));
});
