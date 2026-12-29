import { expect } from "bun:test";

import { Effect, Layer, Record as EffectRecord } from "effect";

import { conflictWithTrunk } from "../../../testing/conflicts";
import {
  fakeGitHub,
  gitHubCalls,
  setUpGitHub,
  setUpPullRequestsAB,
} from "../../../testing/fake-github";
import { layer } from "../../../testing/it-effect";
import { openPullRequest, openPullRequestsAB, stackOf } from "../../../testing/pull-requests";
import { ScratchRepository, scratchRepository } from "../../../testing/scratch-repository";
import { submitting } from "../../../testing/submit";
import { NotAStack } from "./changes";

layer(Layer.merge(scratchRepository, fakeGitHub))("submit", (it) => {
  it("submits a change and the ones below it where a change above has conflicts", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* conflictWithTrunk("c");
      yield* submitting({ revision: "b" });
      const branches = yield* repository.branches;
      expect({
        branches: EffectRecord.keys(branches),
        calls: yield* gitHubCalls,
      }).toStrictEqual({
        branches: ["a", "b", "main"],
        calls: ["open a on main as a draft", "open b on a as a draft", "create stack 99,100"],
      });
    }));

  it("fails before pushing anything where a submitted change has conflicts", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* conflictWithTrunk("b");
      const failure = yield* Effect.flip(submitting({ revision: "b" }));
      const labels = yield* repository.labels("b");
      const branches = yield* repository.branches;
      expect({
        branches: EffectRecord.keys(branches),
        calls: yield* gitHubCalls,
        failure,
      }).toStrictEqual({
        branches: ["main"],
        calls: [],
        failure: NotAStack.make({ message: `resolve the conflicts first:\n${labels}` }),
      });
    }));

  it("takes a description that starts with a hyphen from GitHub", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a");
      yield* repository.jj("git", "push", "--all");
      yield* setUpGitHub({ open: { a: openPullRequest("main", 1, "- a better") } });
      yield* submitting();
      const described = yield* repository.description("a");
      expect(described).toBe("- a better");
    }));

  it.each([
    { setting: "git.fetch", value: "fork" },
    { setting: "git.push", value: "fork" },
    { setting: "git.confirm-before-push", value: "always" },
  ])("submits to origin where $setting is $value", ({ setting, value }) =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a");
      yield* repository.jj("config", "set", "--repo", setting, value);
      yield* submitting();
      const branches = yield* repository.branches;
      expect(branches).toStrictEqual({
        a: yield* repository.commitOf("a"),
        main: yield* repository.commitOf("main"),
      });
    }),
  );
  it("leaves git showing the pushed commit as origin's", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a");
      yield* repository.jj("git", "push", "--all");
      yield* repository.jj("edit", "a");
      yield* repository.write("a.txt", "edited\n");
      yield* submitting();
      const readGit = ["util", "exec", "--", "git", "rev-parse", "refs/remotes/origin/a"];
      // Without the flag, this command would update git's branches itself.
      const inGit = yield* repository.jj("--ignore-working-copy", ...readGit);
      const pushed = yield* repository.commitOf("a");
      expect(inGit).toBe(`${pushed}\n`);
    }));

  it("pushes the bookmarks, opens the missing pull requests and registers a new stack", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b");
      yield* submitting();
      const branches = yield* repository.branches;
      expect({
        branches: EffectRecord.keys(branches),
        calls: yield* gitHubCalls,
      }).toStrictEqual({
        branches: ["a", "b", "main"],
        calls: ["open a on main as a draft", "open b on a as a draft", "create stack 99,100"],
      });
    }));

  it("opens the missing pull requests ready for review when not drafts", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b");
      yield* submitting({ draft: false });
      const calls = yield* gitHubCalls;
      expect(calls).toStrictEqual(["open a on main", "open b on a", "create stack 99,100"]);
    }));

  it("marks the existing drafts ready when not drafts, and opens the missing ones ready", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* setUpGitHub({
        open: { ...openPullRequestsAB, b: { ...openPullRequestsAB.b, draft: false } },
        stacks: stackOf(1, 2),
      });
      yield* submitting({ draft: false });
      const calls = yield* gitHubCalls;
      expect(calls).toStrictEqual(["open c on b", "add 99 to #7", "publish #1"]);
    }));

  it("changes nothing on GitHub for a stack already in order", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b");
      yield* setUpPullRequestsAB();
      yield* submitting();
      const calls = yield* gitHubCalls;
      expect(calls).toStrictEqual([]);
    }));

  it("appends a pull request opened on top", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* setUpPullRequestsAB();
      yield* submitting();
      const calls = yield* gitHubCalls;
      expect(calls).toStrictEqual(["open c on b as a draft", "add 99 to #7"]);
    }));

  it("submits a named change and the ones below it, from a working copy elsewhere", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* repository.jj("new", "main", "-m", "d");
      yield* submitting({ revision: "b" });
      const branches = yield* repository.branches;
      expect({
        branches: EffectRecord.keys(branches),
        calls: yield* gitHubCalls,
      }).toStrictEqual({
        branches: ["a", "b", "main"],
        calls: ["open a on main as a draft", "open b on a as a draft", "create stack 99,100"],
      });
    }));
});
