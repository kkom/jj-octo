import { expect } from "bun:test";

import { Array as EffectArray, Effect, Layer } from "effect";

import { PullRequestNumberSchema } from "../../../clients/github/types";
import { PrDescriptions } from "../../../clients/pr-descriptions";
import { rejectingPushes } from "../../../testing/branch-changes";
import {
  fakeGitHub,
  gitHubCalls,
  setUpGitHub,
  setUpPullRequestsABWithA,
} from "../../../testing/fake-github";
import { layer } from "../../../testing/it-effect";
import { openPullRequestsAB, stackOf } from "../../../testing/pull-requests";
import { pushedStack, ScratchRepository } from "../../../testing/scratch-repository";
import { describeAInParagraphs, failureOf, submitting } from "../../../testing/submit";
import { DescriptionConflict } from "./descriptions";

// Records that GitHub and the change agreed on `a`'s description in paragraphs.
const recordAgreed = Effect.gen(function* () {
  const repository = yield* ScratchRepository;
  const store = yield* PrDescriptions;
  const commit = yield* repository.commitOf("a");
  const pullRequest = PullRequestNumberSchema.make(1);
  yield* store.write({ bookmark: "a", commit, description: "a\n\nfirst\n\nsecond", pullRequest });
});

const CONFLICT_IN_B = DescriptionConflict.make({
  message: EffectArray.join(
    [
      "the description of b changed here and in #2, in the same lines:",
      "",
      "<<<<<<< local",
      "b here",
      "=======",
      "b on GitHub",
      ">>>>>>> GitHub",
      "",
      "Write the one to keep with `jj describe -r b`, then run `jj gh submit --overwrite-descriptions`.",
    ],
    "\n",
  ),
});

layer(Layer.merge(pushedStack("a", "b"), fakeGitHub))(
  "submit, with the recorded descriptions",
  (it) => {
    // The calls hold the first submit's too, which sends nothing.
    it("merges a GitHub edit with a local edit pushed without submit, from the recorded description", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* describeAInParagraphs;
        yield* setUpPullRequestsABWithA("a", "first\n\nsecond");
        yield* submitting();
        yield* repository.jj("describe", "-r", "a", "-m", "a better\n\nfirst\n\nsecond");
        yield* repository.jj("git", "push", "--bookmark", "a");
        yield* setUpPullRequestsABWithA("a", "first\n\nsecond, reworded");
        yield* submitting();
        expect({
          calls: yield* gitHubCalls,
          described: yield* repository.description("a"),
        }).toStrictEqual({
          calls: ["describe #1 as a better"],
          described: "a better\n\nfirst\n\nsecond, reworded",
        });
      }));

    it("merges edits on both sides against the record of the commit the change was made from", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* describeAInParagraphs;
        yield* recordAgreed;
        yield* repository.jj("describe", "-r", "a", "-m", "a better\n\nfirst\n\nsecond");
        yield* repository.jj("git", "push", "--bookmark", "a");
        yield* setUpPullRequestsABWithA("a", "first\n\nsecond, reworded");
        yield* submitting();
        expect({
          calls: yield* gitHubCalls,
          described: yield* repository.description("a"),
        }).toStrictEqual({
          calls: ["describe #1 as a better"],
          described: "a better\n\nfirst\n\nsecond, reworded",
        });
      }));

    it("ignores a record of a commit that another clone's push replaced", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* describeAInParagraphs;
        yield* recordAgreed;
        yield* repository.elsewhere("git", "fetch");
        yield* repository.elsewhere("bookmark", "track", "a@origin", "b@origin");
        yield* repository.elsewhere("describe", "-r", "a", "-m", "a\n\nfirst\n\nsecond, elsewhere");
        yield* repository.elsewhere("git", "push", "--bookmark", "a");
        yield* repository.jj("git", "fetch");
        yield* repository.jj("describe", "-r", "a", "-m", "a\n\nfirst\n\nsecond, here");
        yield* setUpPullRequestsABWithA("a", "first\n\nsecond, elsewhere");
        yield* submitting({ revision: "b" });
        const calls = yield* gitHubCalls;
        expect(calls).toStrictEqual(["describe #1 as a"]);
      }));

    it("reads against a pushed description that GitHub took after the record", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* describeAInParagraphs;
        yield* recordAgreed;
        yield* repository.jj("describe", "-r", "a", "-m", "a\n\nfirst\n\nsecond, two");
        yield* repository.jj("git", "push", "--bookmark", "a");
        // Another clone submitted the push, which sent its description to GitHub.
        yield* repository.jj("describe", "-r", "a", "-m", "a\n\nfirst\n\nsecond, three");
        yield* setUpPullRequestsABWithA("a", "first\n\nsecond, two");
        yield* submitting();
        const calls = yield* gitHubCalls;
        expect(calls).toStrictEqual(["describe #1 as a"]);
      }));

    // The calls hold the failed submit's too.
    it("sends a description changed again after a submit that sent it and failed to push", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* describeAInParagraphs;
        yield* recordAgreed;
        yield* repository.jj("describe", "-r", "a", "-m", "a better\n\nfirst\n\nsecond");
        yield* setUpPullRequestsABWithA("a", "first\n\nsecond");
        yield* rejectingPushes("a", failureOf());
        yield* repository.jj("describe", "-r", "a", "-m", "a best\n\nfirst\n\nsecond");
        yield* submitting();
        const calls = yield* gitHubCalls;
        expect(calls).toStrictEqual(["describe #1 as a better", "describe #1 as a best"]);
      }));

    it("sends a description changed after a submit that took it from GitHub, then found a conflict", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* describeAInParagraphs;
        yield* recordAgreed;
        const { a, b } = openPullRequestsAB;
        yield* setUpGitHub({
          open: {
            a: { ...a, body: "first\n\nsecond", title: "a better" },
            b: { ...b, title: "b on GitHub" },
          },
          stacks: stackOf(1, 2),
        });
        yield* repository.jj("describe", "-r", "b", "-m", "b here");
        const failure = yield* failureOf();
        yield* repository.jj("describe", "-r", "a", "-m", "a best\n\nfirst\n\nsecond");
        yield* repository.jj("describe", "-r", "b", "-m", "b on GitHub");
        yield* submitting();
        expect({ calls: yield* gitHubCalls, failure }).toStrictEqual({
          calls: ["describe #1 as a best"],
          failure: CONFLICT_IN_B,
        });
      }));

    // The title changed here, and the body on GitHub.
    it("sends a merged description changed after a submit that merged it, then found a conflict", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* describeAInParagraphs;
        yield* recordAgreed;
        const { a, b } = openPullRequestsAB;
        yield* setUpGitHub({
          open: {
            a: { ...a, body: "first\n\nsecond, reworded" },
            b: { ...b, title: "b on GitHub" },
          },
          stacks: stackOf(1, 2),
        });
        yield* repository.jj("describe", "-r", "a", "-m", "a better\n\nfirst\n\nsecond");
        yield* repository.jj("describe", "-r", "b", "-m", "b here");
        const failure = yield* failureOf();
        const merged = yield* repository.description("a");
        yield* repository.jj("describe", "-r", "a", "-m", "a better\n\nfirst\n\nsecond, again");
        yield* repository.jj("describe", "-r", "b", "-m", "b on GitHub");
        yield* submitting();
        expect({
          calls: yield* gitHubCalls,
          described: yield* repository.description("a"),
          failure,
          merged,
        }).toStrictEqual({
          calls: ["describe #1 as a better"],
          described: "a better\n\nfirst\n\nsecond, again",
          failure: CONFLICT_IN_B,
          merged: "a better\n\nfirst\n\nsecond, reworded",
        });
      }));

    it("takes a description from GitHub again after an undo of a submit that took it and failed", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* describeAInParagraphs;
        yield* setUpPullRequestsABWithA("a better", "first\n\nsecond");
        const before = yield* repository.jj("op", "log", "--no-graph", "-n", "1", "-T", "id");
        yield* rejectingPushes("a", failureOf());
        yield* repository.jj("op", "restore", before);
        // So that taking the description again doesn't make the commit that the undo hid.
        yield* repository.jj("edit", "a");
        yield* repository.write("edit.txt", "edit\n");
        yield* submitting({ revision: "b" });
        expect({
          calls: yield* gitHubCalls,
          described: yield* repository.description("a"),
        }).toStrictEqual({ calls: [], described: "a better\n\nfirst\n\nsecond" });
      }));

    // The calls hold the first submit's too, which sends the local description.
    it("takes a description set back on GitHub to one the change had", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* describeAInParagraphs;
        yield* repository.jj("describe", "-r", "a", "-m", "a better\n\nfirst\n\nsecond");
        yield* setUpPullRequestsABWithA("a", "first\n\nsecond");
        yield* submitting();
        yield* setUpPullRequestsABWithA("a", "first\n\nsecond");
        yield* submitting();
        expect({
          calls: yield* gitHubCalls,
          described: yield* repository.description("a"),
        }).toStrictEqual({ calls: ["describe #1 as a better"], described: "a\n\nfirst\n\nsecond" });
      }));
  },
);
