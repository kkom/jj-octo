import { describe, expect } from "bun:test";

import { Array as EffectArray, Effect } from "effect";

import { conflictWithTrunk } from "../../../testing/conflicts";
import { layer } from "../../../testing/it-effect";
import { ScratchRepository, scratchRepository } from "../../../testing/scratch-repository";
import { stackChanges, withoutConflicts } from "./chain";
import { NotAStack } from "./changes";

const failsWith = (revision: string, message: string) =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(stackChanges(revision));
    expect(failure).toStrictEqual(NotAStack.make({ message }));
  });

layer(scratchRepository)("stackChanges", (it) => {
  it("lists the bookmarks bottom to top", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b");
      const stack = yield* stackChanges("@");
      expect(EffectArray.map(stack, ({ bookmark }) => bookmark)).toStrictEqual(["a", "b"]);
      expect(EffectArray.map(stack, ({ description }) => description)).toStrictEqual([
        "a\n",
        "b\n",
      ]);
    }));

  it("reads bookmark names as they are where jj prints them in quotes", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      const names = ["a-(python)", "b's", 'c "d"\te'];
      yield* repository.stack(...names);
      const stack = yield* stackChanges("@");
      expect(EffectArray.map(stack, ({ bookmark }) => bookmark)).toStrictEqual(names);
    }));

  it("reads a change with conflicts as part of the stack, and says it has them", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b", "c");
      yield* conflictWithTrunk("b");
      const read = (template: string) => (bookmark: string) =>
        repository.jj("log", "--no-graph", "-r", bookmark, "-T", template);
      const changeOf = read("change_id");
      const commitOf = read("commit_id");
      const shortOf = read("change_id.shortest(8)");
      const stack = yield* stackChanges("@");
      const expected = yield* Effect.forEach(
        [
          { bookmark: "a", conflict: false },
          { bookmark: "b", conflict: true },
          { bookmark: "c", conflict: true },
        ],
        ({ bookmark, conflict }) =>
          Effect.gen(function* () {
            const changeId = yield* changeOf(bookmark);
            const commitId = yield* commitOf(bookmark);
            const short = yield* shortOf(bookmark);
            return {
              bookmark,
              changeId,
              commitId,
              conflict,
              description: `${bookmark}\n`,
              label: `${short} ${bookmark}`,
            };
          }),
        { concurrency: 1 },
      );
      expect(stack).toStrictEqual(expected);
      const failure = yield* Effect.flip(withoutConflicts(stack));
      const shortB = yield* shortOf("b");
      const shortC = yield* shortOf("c");
      expect(failure).toStrictEqual(
        NotAStack.make({
          message: EffectArray.join(
            ["resolve the conflicts first:", `${shortB} b`, `${shortC} c`],
            "\n",
          ),
        }),
      );
    }));

  it("fails on a stack with two heads", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b");
      yield* repository.jj("new", "a", "-m", "c");
      const failure = yield* Effect.flip(stackChanges("@"));
      expect(failure).toStrictEqual(
        NotAStack.make({
          message: `the stack has several heads, and a GitHub stack must be a chain:\n${yield* repository.labels("b", "@")}`,
        }),
      );
    }));

  it("fails on a change with no bookmark", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b");
      const labelOfA = yield* repository.labels("a");
      yield* repository.jj("bookmark", "delete", "a");
      const failure = yield* Effect.flip(stackChanges("@"));
      expect(failure).toStrictEqual(
        NotAStack.make({
          message: `these changes have no bookmark naming their branch:\n${labelOfA}`,
        }),
      );
    }));

  it("fails on a change with two bookmarks", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.stack("a", "b");
      yield* repository.jj("bookmark", "create", "extra", "-r", "a");
      const failure = yield* Effect.flip(stackChanges("@"));
      expect(failure).toStrictEqual(
        NotAStack.make({
          message:
            "a pull request has one branch, and these changes have several bookmarks:\na extra",
        }),
      );
    }));

  describe("on no stack", () => {
    it("says the revision is already in the trunk", () =>
      failsWith("main", "`main` is already in the trunk"));

    it("names the untracked remote bookmarks that make it immutable", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.stack("a", "b");
        yield* repository.jj("git", "push", "--bookmark", "b");
        yield* repository.jj("bookmark", "untrack", "b@origin");
        yield* repository.jj("bookmark", "delete", "b");
        yield* failsWith(
          "a",
          "`a` is immutable, since untracked remote bookmarks are on it or above it: b@origin; run `jj bookmark track b --remote origin`",
        );
      }));

    it("says `immutable_heads()` makes it immutable otherwise, as through a tag", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.stack("a", "b");
        yield* repository.jj("tag", "set", "t", "-r", "b");
        yield* failsWith(
          "a",
          "`a` is immutable: `immutable_heads()`, such as a tag, holds it or a change above it",
        );
      }));

    it("names the bottom change that isn't based on the trunk, and the rebase that fixes it", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.stack("a", "b");
        yield* repository.jj("tag", "set", "t", "-r", "a");
        const bottom = yield* repository.shortIdOf("b");
        yield* failsWith(
          "b",
          `\`b\`'s stack isn't based on the trunk; run \`jj rebase -s ${bottom} -d 'trunk()'\``,
        );
      }));

    it("names a divergent bottom change by its commit in the rebase that fixes it", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.stack("a", "b");
        yield* repository.jj("tag", "set", "t", "-r", "a");
        const pushedB = yield* repository.commitOf("b");
        yield* repository.jj("describe", "-r", "b", "-m", "b, elsewhere");
        yield* repository.jj("bookmark", "set", "b", "-r", pushedB, "--allow-backwards");
        const bottom = yield* repository.jj(
          "log",
          "--no-graph",
          "-r",
          pushedB,
          "-T",
          "commit_id.shortest(8)",
        );
        yield* failsWith(
          "b",
          `\`b\`'s stack isn't based on the trunk; run \`jj rebase -s ${bottom} -d 'trunk()'\``,
        );
      }));

    it("says the revision is the empty working copy on the trunk", () =>
      Effect.gen(function* () {
        const repository = yield* ScratchRepository;
        yield* repository.jj("new", "main");
        yield* failsWith(
          "@",
          "`@` is the empty working copy on the trunk; name a change of a stack with `-r`",
        );
      }));
  });
});
