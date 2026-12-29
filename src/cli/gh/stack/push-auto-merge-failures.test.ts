import { expect } from "bun:test";

import { Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";

import { GitHub } from "../../../clients/github/client";
import { GitHubFailed } from "../../../clients/github/failure";
import { autoMerging, callsAndPrinted } from "../../../testing/auto-merge";
import { fakeGitHub, gitHubCalls, setUpGitHub } from "../../../testing/fake-github";
import { layer } from "../../../testing/it-effect";
import { openPullRequestsABC, pullRequests, stackOf } from "../../../testing/pull-requests";
import { ScratchRepository, scratchRepository } from "../../../testing/scratch-repository";
import { failureOf, submitting } from "../../../testing/submit";
import { STILL_OFF } from "./auto-merge";

const { a, b, c } = openPullRequestsABC;

layer(Layer.merge(scratchRepository, fakeGitHub))("auto-merge after a submit that fails", (it) => {
  it("turns auto-merge on again where the submit fails before it registers the stack", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b");
      yield* setUpGitHub({ createForbidden: true, open: { a: autoMerging(a) } });
      const failure = yield* failureOf();
      expect({ ...(yield* callsAndPrinted), failure }).toStrictEqual({
        calls: ["auto-merge off for #1", "auto-merge on for #1 by squash"],
        failure: GitHubFailed.make({ message: "POST /pulls returned 403", status: 403 }),
        printed: [
          "turned auto-merge off for #1 while the stack changes",
          "turned auto-merge on again for #1",
        ],
      });
    }));

  // #1's branch now holds `z` too, so auto-merge would merge both.
  it("says that auto-merge is still off where the submit fails with a new change below", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("z", "a");
      yield* setUpGitHub({ createForbidden: true, open: { a: autoMerging(a) } });
      const failure = yield* failureOf();
      expect({ ...(yield* callsAndPrinted), failure }).toStrictEqual({
        calls: ["auto-merge off for #1"],
        failure: GitHubFailed.make({ message: "POST /pulls returned 403", status: 403 }),
        printed: [
          "turned auto-merge off for #1 while the stack changes",
          `${STILL_OFF}\n#1: the submit failed before it registered the stack`,
        ],
      });
    }));

  // Closing #3 turns off its auto-merge, which covered #1 and #2, and GitHub keeps the stack.
  it("turns auto-merge on again in the stack where it fails after closing an abandoned change", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* repository.jj("git", "push", "--all");
      yield* repository.jj("abandon", "c");
      yield* setUpGitHub({
        commentForbidden: true,
        open: { a: { ...a, draft: false }, b: { ...b, draft: false }, c: autoMerging(c) },
        stacks: stackOf(1, 2, 3),
      });
      const failure = yield* failureOf("b");
      expect({ ...(yield* callsAndPrinted), failure }).toStrictEqual({
        calls: ["close #3", "auto-merge on for #2 and those below by squash"],
        failure: GitHubFailed.make({
          message: "POST /issues/3/comments returned 403",
          status: 403,
        }),
        printed: [
          "closed #3, since the change of c was abandoned",
          "turned auto-merge on again for #1, #2",
        ],
      });
    }));

  it("prints nothing about auto-merge where the failed submit leaves it on", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* setUpGitHub({
        createForbidden: true,
        open: { a: { ...a, draft: false }, b: autoMerging(b) },
        stacks: stackOf(1, 2),
      });
      const github = yield* GitHub;
      const failure = yield* failureOf().pipe(
        Effect.provideService(GitHub, {
          ...github,
          autoMergeOf: () => Effect.fail(GitHubFailed.make({ message: "the network is down" })),
        }),
      );
      expect({ ...(yield* callsAndPrinted), failure }).toStrictEqual({
        calls: [],
        failure: GitHubFailed.make({ message: "POST /pulls returned 403", status: 403 }),
        printed: [],
      });
    }));

  it("leaves auto-merge as it is where it fails to close an abandoned change", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* repository.jj("git", "push", "--all");
      yield* repository.jj("abandon", "c");
      yield* setUpGitHub({
        closeForbidden: true,
        open: { a: { ...a, draft: false }, b: { ...b, draft: false }, c: autoMerging(c) },
        stacks: stackOf(1, 2, 3),
      });
      const failure = yield* failureOf("b");
      expect({ ...(yield* callsAndPrinted), failure }).toStrictEqual({
        calls: [],
        failure: GitHubFailed.make({ message: "PATCH /pulls/3 returned 403", status: 403 }),
        printed: [],
      });
    }));

  // Auto-merge on #2 covered #1. In the new stack, it would also merge #3, which is between them.
  it("doesn't turn auto-merge on above another pull request where the answer to a new stack is lost", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "c", "b");
      yield* setUpGitHub({
        open: { a: { ...a, draft: false }, b: autoMerging(b), c },
        stacks: stackOf(1, 2, 3),
      });
      const github = yield* GitHub;
      const lost = GitHubFailed.make({ message: "the connection closed" });
      const failure = yield* failureOf().pipe(
        Effect.provideService(GitHub, {
          ...github,
          createStack: (numbers) => Effect.andThen(github.createStack(numbers), Effect.fail(lost)),
        }),
      );
      expect({ ...(yield* callsAndPrinted), failure }).toStrictEqual({
        calls: [
          "unstack #7",
          "base #3 → main",
          "base #2 → main",
          "base #3 → a",
          "base #2 → c",
          "create stack 1,3,2",
          "auto-merge on for #1 and those below by squash",
        ],
        failure: lost,
        printed: [
          "dissolved stack #7",
          "turned auto-merge on again for #1",
          `${STILL_OFF}\n#2: the submit failed before it registered the stack`,
        ],
      });
    }));

  // Until the push, #2's branch still holds the commits of `a`, which GitHub would merge.
  it("leaves auto-merge off where the submit fails after it moves a pull request to the trunk", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("b", "c");
      yield* setUpGitHub({
        createForbidden: true,
        open: { a: { ...a, draft: false }, b: autoMerging(b) },
        stacks: stackOf(1, 2),
      });
      const failure = yield* failureOf();
      expect({ ...(yield* callsAndPrinted), failure }).toStrictEqual({
        calls: ["unstack #7", "base #2 → main"],
        failure: GitHubFailed.make({ message: "POST /pulls returned 403", status: 403 }),
        printed: [
          "dissolved stack #7",
          `${STILL_OFF}\n#1: the submit failed before it registered the stack\n#2: the submit failed before it registered the stack`,
        ],
      });
    }));

  // Outside the stack, GitHub would merge #3 into the branch of #2.
  it("turns auto-merge on again only for what GitHub keeps in the stack", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "c", "b");
      yield* setUpGitHub({
        open: { a: { ...a, draft: false }, b: { ...b, draft: false }, c: autoMerging(c) },
        queued: pullRequests(1),
        stacks: stackOf(1, 2, 3),
      });
      const failure = yield* failureOf();
      expect({ ...(yield* callsAndPrinted), failure }).toStrictEqual({
        calls: ["unstack #7", "auto-merge on for #1 and those below by squash"],
        failure: GitHubFailed.make({ message: "GitHub kept #1 in stack #7" }),
        printed: [
          "turned auto-merge on again for #1",
          `${STILL_OFF}\n#2: the submit failed before it registered the stack\n#3: the submit failed before it registered the stack`,
        ],
      });
    }));

  it("still turns auto-merge on again where the submit is interrupted meanwhile", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b");
      yield* setUpGitHub({ open: { a: autoMerging(a) } });
      const github = yield* GitHub;
      const turningOn = yield* Deferred.make<undefined>();
      const submitted = yield* submitting().pipe(
        Effect.provideService(GitHub, {
          ...github,
          enableAutoMerge: (...args) =>
            Deferred.succeed(turningOn, undefined).pipe(
              Effect.andThen(Effect.sleep("2 seconds")),
              Effect.andThen(github.enableAutoMerge(...args)),
            ),
        }),
        Effect.forkChild,
      );
      yield* Deferred.await(turningOn);
      const interrupting = yield* Effect.forkChild(Fiber.interrupt(submitted));
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(interrupting);
      const calls = yield* gitHubCalls;
      expect(calls).toStrictEqual([
        "auto-merge off for #1",
        "open b on a as a draft",
        "create stack 1,99",
        "auto-merge on for #1 and those below by squash",
      ]);
    }));
});
