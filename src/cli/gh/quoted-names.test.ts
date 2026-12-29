import { expect } from "bun:test";

import { Array as EffectArray, Effect, Layer } from "effect";

import {
  addCommitOnGitHub,
  moveTrunkOnGitHub,
  squashMergeOnGitHub,
} from "../../testing/branch-changes";
import { fakeGitHub, fakeGitHubHolding, gitHubCalls, setUpGitHub } from "../../testing/fake-github";
import { layer } from "../../testing/it-effect";
import { openPullRequest, stackOf } from "../../testing/pull-requests";
import {
  pushedStack,
  ScratchRepository,
  scratchRepository,
} from "../../testing/scratch-repository";
import { failureOf, submitting } from "../../testing/submit";
import { syncing } from "../../testing/sync";
import { addWorkspace } from "../../testing/workspace";
import { bookmarkRevset, exactPattern, NotAStack } from "./stack/changes";
import { DescriptionConflict } from "./stack/descriptions";

// The commands on a stack with a bookmark whose name jj prints in quotes.

const QUOTED = "a-(python)";

layer(Layer.merge(scratchRepository, fakeGitHub))("submit, with a name jj quotes", (it) => {
  it("pushes the bookmark and opens its pull request", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack(QUOTED, "b");
      yield* submitting();
      expect({
        branches: yield* repository.branches,
        calls: yield* gitHubCalls,
      }).toStrictEqual({
        branches: {
          [QUOTED]: yield* repository.commitOf(bookmarkRevset(QUOTED)),
          b: yield* repository.commitOf("b"),
          main: yield* repository.commitOf("main"),
        },
        calls: [
          `open ${QUOTED} on main as a draft`,
          `open b on ${QUOTED} as a draft`,
          "create stack 99,100",
        ],
      });
    }));
});

const pullRequestsOnGitHub = fakeGitHubHolding(
  setUpGitHub({
    open: { [QUOTED]: openPullRequest("main", 1, QUOTED), b: openPullRequest(QUOTED, 2, "b") },
    stacks: stackOf(1, 2),
  }),
);

layer(Layer.merge(pushedStack(QUOTED, "b"), pullRequestsOnGitHub))(
  "a pushed stack with a name jj quotes",
  (it) => {
    it("submits an edit, rebased onto the moved trunk", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.jj("edit", bookmarkRevset(QUOTED));
        yield* repository.write("edit.txt", "edit\n");
        yield* moveTrunkOnGitHub();
        yield* submitting({ revision: "b" });
        expect({
          branches: yield* repository.branches,
          calls: yield* gitHubCalls,
          files: yield* repository.files("b"),
        }).toStrictEqual({
          branches: {
            [QUOTED]: yield* repository.commitOf(bookmarkRevset(QUOTED)),
            b: yield* repository.commitOf("b"),
            main: yield* repository.commitOf("main@origin"),
          },
          calls: [],
          files: [`${QUOTED}.txt`, "b.txt", "base.txt", "edit.txt", "trunk.txt"],
        });
      }));

    it("folds a commit GitHub added into the edited change in a sync", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.jj("edit", bookmarkRevset(QUOTED));
        yield* repository.write("edit.txt", "edit\n");
        yield* addCommitOnGitHub(QUOTED);
        yield* syncing();
        const log = yield* repository.log;
        expect(log).toStrictEqual([`${QUOTED} [${QUOTED}]`, "b [b]"]);
      }));

    it("quotes the name in the command that settles a description conflict", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.jj("describe", "-r", bookmarkRevset(QUOTED), "-m", "locally");
        yield* setUpGitHub({ open: { [QUOTED]: openPullRequest("main", 1, "on GitHub") } });
        const failure = yield* failureOf(bookmarkRevset(QUOTED));
        expect(failure).toStrictEqual(
          DescriptionConflict.make({
            message: EffectArray.join(
              [
                `the description of ${QUOTED} changed here and in #1, in the same lines:`,
                "",
                "<<<<<<< local",
                "locally",
                "=======",
                "on GitHub",
                ">>>>>>> GitHub",
                "",
                `Write the one to keep with \`jj describe -r '"${QUOTED}"'\`, then run \`jj gh submit --overwrite-descriptions\`.`,
              ],
              "\n",
            ),
          }),
        );
      }));

    it("quotes the name in the command that tracks an untracked bookmark", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.jj("bookmark", "untrack", exactPattern(QUOTED), "--remote", "origin");
        const failure = yield* failureOf(bookmarkRevset(QUOTED));
        expect(failure).toStrictEqual(
          NotAStack.make({
            message: `\`${bookmarkRevset(QUOTED)}\` is immutable, since untracked remote bookmarks are on it or above it: "${QUOTED}"@origin; run \`jj bookmark track '"${QUOTED}"' --remote origin\``,
          }),
        );
      }));

    it("abandons the merged change in a sync, and forgets its bookmark", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* squashMergeOnGitHub(QUOTED, { deleted: false });
        yield* syncing();
        expect({
          bookmarks: yield* repository.jj(
            "bookmark",
            "list",
            "--all-remotes",
            exactPattern(QUOTED),
          ),
          log: yield* repository.log,
        }).toStrictEqual({ bookmarks: "", log: ["b [b]"] });
      }));

    // With another workspace's stack to skip, a sync names each branch to fetch.
    it("fetches the branch of a deleted bookmark in a sync", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.stack("c");
        yield* addWorkspace("c");
        yield* repository.jj("new", "b");
        yield* repository.jj("bookmark", "delete", exactPattern(QUOTED));
        yield* addCommitOnGitHub(QUOTED);
        yield* syncing();
        const branches = yield* repository.branches;
        const fetched = yield* repository.commitOf(
          `remote_bookmarks(${exactPattern(QUOTED)}, remote=origin)`,
        );
        expect(fetched).toBe(branches[QUOTED] ?? "");
      }));
  },
);
