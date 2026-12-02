import { expect } from "bun:test";

import { Effect, Layer } from "effect";

import { moveTrunkOnGitHub, squashMergeOnGitHub } from "../../../testing/branch-changes";
import { fakeGitHubHolding, setUpPullRequestsAB } from "../../../testing/fake-github";
import { layer } from "../../../testing/it-effect";
import { pushedStack, ScratchRepository } from "../../../testing/scratch-repository";
import { failureOf, submitting } from "../../../testing/submit";
import { ConflictsWithTrunk } from "./sync-stack";

// What the submit fails with where the stack of `a` and `b` would conflict with the trunk.
const conflictsWithTrunk = Effect.gen(function* () {
  const repository = yield* ScratchRepository;
  const bottom = yield* repository.shortIdOf("a");
  return ConflictsWithTrunk.make({
    message: `the stack conflicts with the trunk, so nothing was pushed; run \`jj rebase -s ${bottom} -d 'trunk()'\`, resolve the conflicts, then submit again`,
  });
});

layer(Layer.merge(pushedStack("a", "b"), fakeGitHubHolding(setUpPullRequestsAB())))(
  "submit, where the trunk moved on GitHub",
  (it) => {
    it("rebases onto the trunk a stack that didn't change on GitHub, and pushes it", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* moveTrunkOnGitHub();
        const onGitHub = yield* repository.branches;
        yield* submitting();
        expect({
          branches: yield* repository.branches,
          files: yield* repository.files("b"),
          log: yield* repository.log,
        }).toStrictEqual({
          branches: {
            ...onGitHub,
            a: yield* repository.commitOf("a"),
            b: yield* repository.commitOf("b"),
          },
          files: ["a.txt", "b.txt", "base.txt", "trunk.txt"],
          log: ["a [a]", "b [b]"],
        });
      }));

    it("fails before pushing where the stack would conflict with the trunk, and leaves it", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* moveTrunkOnGitHub("b.txt");
        const branches = yield* repository.branches;
        const failure = yield* failureOf();
        expect({
          below: yield* repository.description("a-"),
          branches: yield* repository.branches,
          failure,
          log: yield* repository.log,
        }).toStrictEqual({
          below: "base",
          branches,
          failure: yield* conflictsWithTrunk,
          log: ["a [a]", "b [b]"],
        });
      }));

    it("fails before pushing where a change above the one submitted would conflict", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.jj("new", "b", "-m", "c");
        yield* repository.write("trunk.txt", "c's own\n");
        yield* moveTrunkOnGitHub();
        const branches = yield* repository.branches;
        const failure = yield* failureOf("b");
        expect({
          below: yield* repository.description("a-"),
          branches: yield* repository.branches,
          failure,
        }).toStrictEqual({ below: "base", branches, failure: yield* conflictsWithTrunk });
      }));

    it("submits a change named with -r from an empty working copy on the trunk", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.jj("new", "main");
        yield* moveTrunkOnGitHub();
        yield* submitting({ revision: "b" });
        expect({
          files: yield* repository.files("b"),
          pushedB: yield* repository.commitOf("b@origin"),
        }).toStrictEqual({
          files: ["a.txt", "b.txt", "base.txt", "trunk.txt"],
          pushedB: yield* repository.commitOf("b"),
        });
      }));

    it("fails before pushing where the rebase after a merge gives a change above conflicts", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.jj("new", "b", "-m", "c");
        yield* repository.write("trunk.txt", "c's own\n");
        yield* squashMergeOnGitHub("a");
        yield* moveTrunkOnGitHub();
        const branches = yield* repository.branches;
        const failure = yield* failureOf("b");
        expect({ branches: yield* repository.branches, failure }).toStrictEqual({
          branches,
          failure: ConflictsWithTrunk.make({
            message: `the rebase onto the trunk gave these changes conflicts, so nothing was pushed; resolve them, then submit again:\n${yield* repository.labels("@")}`,
          }),
        });
      }));

    it("leaves the other stacks where they were", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.stack("c");
        yield* moveTrunkOnGitHub();
        yield* submitting({ revision: "b" });
        expect({
          belowB: yield* repository.files("b"),
          belowC: yield* repository.description("c-"),
        }).toStrictEqual({
          belowB: ["a.txt", "b.txt", "base.txt", "trunk.txt"],
          belowC: "base",
        });
      }));
  },
);
