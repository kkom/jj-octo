import { expect } from "bun:test";

import { Effect, Layer } from "effect";

import { fakeGitHub, gitHubCalls, setUpGitHub } from "../../../testing/fake-github";
import { layer } from "../../../testing/it-effect";
import { openPullRequest, openPullRequestsAB, stackOf } from "../../../testing/pull-requests";
import { pushedStack, ScratchRepository } from "../../../testing/scratch-repository";
import { failureOf, submitting } from "../../../testing/submit";
import { WouldMerge } from "./would-merge";

// Sets up the pull request of `c`, whose head is the commit pushed for `c`, then moves each bookmark
// up by one change. So `b` is at that commit.
const moveUp = ({ base = "b", head }: { readonly base?: string; readonly head?: string } = {}) =>
  Effect.gen(function* () {
    const repository = yield* ScratchRepository;
    const pushed = yield* repository.commitOf("c");
    const c = { ...openPullRequest(base, 3, "c"), head: head ?? pushed };
    yield* setUpGitHub({ open: { ...openPullRequestsAB, c }, stacks: stackOf(1, 2) });
    yield* repository.jj("new", "c", "-m", "d");
    yield* repository.jj("bookmark", "create", "n", "-r", "a");
    yield* repository.jj("bookmark", "move", "a", "--to", "b");
    yield* repository.jj("bookmark", "move", "b", "--to", "c");
    yield* repository.jj("bookmark", "move", "c", "--to", "@");
  });

// What a submit of `b` does on GitHub.
const SUBMITTED = [
  "describe #1 as b",
  "describe #2 as c",
  "unstack #7",
  "open n on main as a draft",
  "base #1 → n",
  "create stack 99,1,2",
];

layer(Layer.merge(pushedStack("a", "b", "c"), fakeGitHub))(
  "a pull request above the submitted ones",
  (it) => {
    const wouldMerge = WouldMerge.make({
      message:
        "b now has the commit that was pushed for c, so pushing it would make GitHub close #3 as merged; run `jj gh submit -r c` first",
    });

    it("stops the submit where the push would close it as merged", () =>
      Effect.gen(function* () {
        yield* moveUp();
        const failure = yield* failureOf("b");
        expect(failure).toStrictEqual(wouldMerge);
        const calls = yield* gitHubCalls;
        expect(calls).toStrictEqual([]);
      }));

    it("stops the submit where its bookmark is conflicted too", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.jj("new", "main", "-m", "other");
        yield* repository.write("other.txt", "other\n");
        yield* repository.jj("bookmark", "create", "other", "-r", "@");
        yield* moveUp();
        // As if another jj command moved `c` at the same time.
        yield* repository.jj("bookmark", "set", "c", "-B", "-r", "other", "--at-operation", "@-");
        const failure = yield* failureOf("b");
        expect(failure).toStrictEqual(wouldMerge);
      }));

    it.each([
      { differs: "it's based on the trunk", pullRequest: { base: "main" } },
      { differs: "GitHub has a newer commit for it", pullRequest: { head: "newer" } },
    ])("doesn't stop the submit where $differs", ({ pullRequest }) =>
      Effect.gen(function* () {
        yield* moveUp(pullRequest);
        yield* submitting({ revision: "b" });
        const calls = yield* gitHubCalls;
        expect(calls).toStrictEqual(SUBMITTED);
      }),
    );

    it("doesn't stop the submit where its bookmark was deleted", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* moveUp();
        yield* repository.jj("bookmark", "delete", "c");
        yield* submitting({ revision: "b" });
        const calls = yield* gitHubCalls;
        expect(calls).toStrictEqual(SUBMITTED);
      }));
  },
);
