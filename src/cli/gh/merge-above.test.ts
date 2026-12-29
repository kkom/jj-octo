import { expect } from "bun:test";

import { Effect, Layer } from "effect";
import { TestConsole } from "effect/testing";

import { squashMergeOnGitHub } from "../../testing/branch-changes";
import {
  fakeGitHub,
  gitHubCalls,
  setUpGitHub,
  setUpPullRequestsAB,
} from "../../testing/fake-github";
import { layer } from "../../testing/it-effect";
import { merging } from "../../testing/merge";
import { openPullRequestsAB, pullRequest, stackOf } from "../../testing/pull-requests";
import { pushedStack, ScratchRepository } from "../../testing/scratch-repository";
import { addWorkspace } from "../../testing/workspace";
import { NotMergeable } from "./merge";
import { NotAStack } from "./stack/changes";

layer(Layer.merge(pushedStack("a", "b"), fakeGitHub))(
  "merge, with a change above that has no pull request",
  (it) => {
    const withoutPullRequestB = setUpGitHub({
      onMerge: () => squashMergeOnGitHub("a"),
      open: { a: openPullRequestsAB.a },
    });

    it("rebases it under a tracked bookmark, and says `jj gh submit` opens its pull request", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        const pushed = yield* repository.branches;
        yield* withoutPullRequestB;
        yield* merging("a");
        const branches = yield* repository.branches;
        expect({
          b: branches["b"],
          calls: yield* gitHubCalls,
          files: yield* repository.files("b"),
          log: yield* repository.log,
          stderr: yield* TestConsole.errorLines,
        }).toStrictEqual({
          b: pushed["b"],
          calls: ["merge #1"],
          files: ["a.txt", "b.txt", "base.txt"],
          log: ["b [b]"],
          stderr: [
            "merging #1",
            "merged up to #1",
            "abandoned the changes whose pull requests merged: a",
            "no pull request yet for b; `jj gh submit` opens it",
          ],
        });
      }));

    it("merges under an untracked remote bookmark, leaves the stack and says how to sync it", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.jj("bookmark", "untrack", "b@origin");
        yield* repository.jj("bookmark", "delete", "b");
        const before = yield* repository.log;
        yield* withoutPullRequestB;
        yield* merging("a");
        expect({
          calls: yield* gitHubCalls,
          log: yield* repository.log,
          stderr: yield* TestConsole.errorLines,
        }).toStrictEqual({
          calls: ["merge #1"],
          log: before,
          stderr: [
            "merging #1",
            "merged up to #1",
            "left the stack as it was: `a` is immutable, since untracked remote bookmarks are on it or above it: b@origin; run `jj bookmark track b --remote origin`; once it's mutable, run `jj gh sync`, with `--all-workspaces` where only other workspaces' working copies are on the stack",
          ],
        });
      }));

    it("leaves a divergent copy of the merged change on another stack", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        const pushedA = yield* repository.commitOf("a");
        yield* repository.jj("describe", "-r", "a", "-m", "a, elsewhere");
        yield* repository.jj("bookmark", "set", "a", "-r", pushedA, "--allow-backwards");
        yield* withoutPullRequestB;
        yield* merging("a");
        const log = yield* repository.log;
        expect(log).toStrictEqual(["a, elsewhere []", "b [b]"]);
      }));
  },
);

layer(Layer.merge(pushedStack("a", "b"), fakeGitHub))("merge, at the bottom of the stack", (it) => {
  it("names the untracked remote bookmark that makes a change below immutable", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.jj("new", "b", "-m", "c");
      yield* repository.jj("bookmark", "create", "c", "-r", "@");
      yield* repository.jj("bookmark", "untrack", "b@origin");
      yield* repository.jj("bookmark", "delete", "b");
      const failure = yield* Effect.flip(merging("c"));
      expect(failure).toStrictEqual(
        NotAStack.make({
          message:
            "`c` or a change below it is immutable, since untracked remote bookmarks are on it or above it: b@origin; run `jj bookmark track b --remote origin`",
        }),
      );
    }));

  it("merges nothing where a change's only merged pull request is from an earlier commit", () =>
    Effect.gen(function* () {
      yield* setUpGitHub({
        open: { b: openPullRequestsAB.b },
        pullRequestsFrom: (branch) =>
          branch === "a" ? [pullRequest(3, "merged", "0123abcd")] : [],
      });
      const failure = yield* Effect.flip(merging("b"));
      expect({ calls: yield* gitHubCalls, failure }).toStrictEqual({
        calls: [],
        failure: NotMergeable.make({
          message: "no open pull request for a; run `jj gh submit` first",
        }),
      });
    }));

  it("says the stack isn't on the trunk, where it's on another person's untracked branch", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.jj("new", "main", "-m", "f");
      yield* repository.write("f.txt", "f\n");
      yield* repository.jj("bookmark", "create", "f", "-r", "@");
      yield* repository.jj("git", "push", "--bookmark", "f");
      yield* repository.jj("bookmark", "untrack", "f@origin");
      yield* repository.jj("bookmark", "delete", "f");
      yield* repository.jj("rebase", "-s", "a", "-d", "f@origin");
      const bottom = yield* repository.shortIdOf("a");
      const failure = yield* Effect.flip(merging("b"));
      expect(failure).toStrictEqual(
        NotAStack.make({
          message: `\`b\`'s stack isn't based on the trunk; run \`jj rebase -s ${bottom} -d 'trunk()'\``,
        }),
      );
    }));

  it("merges nothing where the stack is on another branch's immutable changes", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.jj("new", "main", "-m", "f");
      yield* repository.write("f.txt", "f\n");
      yield* repository.jj("tag", "set", "f", "-r", "@");
      yield* repository.jj("rebase", "-s", "a", "-d", "f");
      yield* setUpPullRequestsAB();
      const bottom = yield* repository.shortIdOf("a");
      const failure = yield* Effect.flip(merging("b"));
      expect({ calls: yield* gitHubCalls, failure }).toStrictEqual({
        calls: [],
        failure: NotAStack.make({
          message: `\`b\`'s stack isn't based on the trunk; run \`jj rebase -s ${bottom} -d 'trunk()'\``,
        }),
      });
    }));

  it("rebases another workspace's empty working copy on the stack it merged whole", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* addWorkspace("b");
      yield* repository.jj("new", "main", "-m", "c");
      yield* setUpPullRequestsAB({
        onMerge: () =>
          Effect.gen(function* () {
            yield* squashMergeOnGitHub("a", { deleted: false });
            yield* squashMergeOnGitHub("b", { deleted: false });
          }),
      });
      yield* merging("b");
      const files = yield* repository.files("other@");
      expect(files).toStrictEqual(["a.txt", "b.txt", "base.txt"]);
    }));

  it("merges above a change whose pull request merged since the last sync", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* setUpPullRequestsAB({ onMerge: () => squashMergeOnGitHub("b") });
      yield* squashMergeOnGitHub("a", { above: ["b"] });
      yield* merging("b");
      expect({ calls: yield* gitHubCalls, log: yield* repository.log }).toStrictEqual({
        calls: ["merge the stack up to #2"],
        log: [],
      });
    }));

  it("merges nothing where the bottom pull request isn't based on the trunk", () =>
    Effect.gen(function* () {
      yield* setUpGitHub({
        open: { ...openPullRequestsAB, a: { ...openPullRequestsAB.a, base: "release" } },
        stacks: stackOf(1, 2),
      });
      const failure = yield* Effect.flip(merging("b"));
      expect({ calls: yield* gitHubCalls, failure }).toStrictEqual({
        calls: [],
        failure: NotMergeable.make({
          message: "#1 of a is based on release, not the trunk; run `jj gh submit` first",
        }),
      });
    }));
});
