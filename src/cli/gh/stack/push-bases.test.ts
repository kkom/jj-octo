import { expect } from "bun:test";

import { Effect } from "effect";

import { GitHub } from "../../../clients/github/client";
import { GitHubFailed } from "../../../clients/github/failure";
import { gitHubCalls } from "../../../testing/fake-github";
import { layer } from "../../../testing/it-effect";
import { pushedPullRequests } from "../../../testing/pushes";
import { ScratchRepository } from "../../../testing/scratch-repository";
import { failureOf, submitting } from "../../../testing/submit";

layer(pushedPullRequests("a", "b", "c"))("the base that a pushed pull request has", (it) => {
  it("is the new branch below, for a pull request above an inserted change", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.jj("new", "--insert-after", "a", "-m", "n");
      yield* repository.write("n.txt", "n\n");
      yield* repository.jj("bookmark", "create", "n", "-r", "@");
      yield* submitting({ revision: "c" });
      const calls = yield* gitHubCalls;
      expect(calls).toStrictEqual([
        "unstack #7",
        "open n on a as a draft",
        "base #2 → n",
        "create stack 1,99,2,3",
        "GitHub compared #2 with n in a stack",
        "GitHub compared #3 with b in a stack",
      ]);
    }));

  // GitHub rejects basing #2 on the old `c`, which has every commit of it.
  it("is the new branch below, for pull requests that swapped places", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.jj("rebase", "-r", "c", "--insert-before", "b");
      yield* submitting({ revision: "b" });
      const calls = yield* gitHubCalls;
      expect(calls).toStrictEqual([
        "unstack #7",
        "base #3 → a",
        "create stack 1,3",
        "GitHub compared #3 with a in a stack",
        "base #2 → c",
        "add 2 to #8",
        "GitHub compared #2 with c in a stack",
      ]);
    }));

  it("is the trunk, for a pull request whose changes below were dropped", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.jj("rebase", "-r", "b", "--onto", "main");
      yield* repository.jj("rebase", "-r", "c", "--onto", "main");
      yield* submitting({ revision: "c" });
      const calls = yield* gitHubCalls;
      expect(calls).toStrictEqual(["unstack #7", "base #3 → main", "GitHub compared #3 with main"]);
    }));

  // GitHub rejects basing #2 on `n`, which has every commit pushed for #2.
  it("is the trunk, for a pull request whose pushed commit is now another change's", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.jj("new", "--insert-after", "b", "-m", "more");
      yield* repository.write("more.txt", "more\n");
      yield* repository.jj("bookmark", "create", "n", "-r", "b");
      yield* repository.jj("bookmark", "move", "b", "--to", "@");
      yield* submitting({ revision: "c" });
      const calls = yield* gitHubCalls;
      expect(calls).toStrictEqual([
        "describe #2 as more",
        "unstack #7",
        "base #2 → main",
        "open n on a as a draft",
        "GitHub compared #2 with main",
        "base #2 → n",
        "create stack 1,99,2,3",
        "GitHub compared #3 with b in a stack",
      ]);
    }));

  // #1's branch now holds the commit pushed for #2, whose base is still `a`.
  it("is the trunk, for pull requests whose bookmarks each moved up by one change", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      yield* repository.jj("new", "c", "-m", "d");
      yield* repository.jj("bookmark", "create", "n", "-r", "a");
      yield* repository.jj("bookmark", "move", "a", "--to", "b");
      yield* repository.jj("bookmark", "move", "b", "--to", "c");
      yield* repository.jj("bookmark", "move", "c", "--to", "@");
      yield* submitting({ revision: "c" });
      const calls = yield* gitHubCalls;
      expect(calls).toStrictEqual([
        "describe #1 as b",
        "describe #2 as c",
        "describe #3 as d",
        "unstack #7",
        "base #2 → main",
        "base #3 → main",
        "open n on main as a draft",
        "GitHub compared #1 with main",
        "base #1 → n",
        "GitHub compared #2 with main",
        "base #2 → a",
        "GitHub compared #3 with main",
        "base #3 → b",
        "create stack 99,1,2,3",
      ]);
    }));

  it("is the branch below, though a file changes between two pushes", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      const github = yield* GitHub;
      yield* repository.jj("new", "--insert-after", "a", "-m", "n");
      yield* repository.write("n.txt", "n\n");
      yield* repository.jj("bookmark", "create", "n", "-r", "@");
      yield* submitting({ revision: "c" }).pipe(
        Effect.provideService(GitHub, {
          ...github,
          setBase: (number, base) =>
            Effect.andThen(repository.write("n.txt", "edited\n"), github.setBase(number, base)),
        }),
      );
      const { a, b, c, n } = yield* repository.branches;
      const parents = yield* repository.git("log", "--format=%P", "-3", c ?? "");
      expect(parents).toBe(`${b}\n${n}\n${a}\n`);
    }));

  it("is the branch below, after a submit that failed between two pushes", () =>
    Effect.gen(function* () {
      const repository = yield* ScratchRepository;
      const github = yield* GitHub;
      yield* repository.jj("rebase", "-r", "c", "--insert-before", "b");
      const lost = GitHubFailed.make({ message: "the connection closed" });
      const failure = yield* failureOf("b").pipe(
        Effect.provideService(GitHub, {
          ...github,
          setBase: (number, base) =>
            base === "c" ? Effect.fail(lost) : github.setBase(number, base),
        }),
      );
      const failedCalls = yield* gitHubCalls;
      yield* submitting({ revision: "b" });
      const calls = yield* gitHubCalls;
      expect({
        after: calls.slice(failedCalls.length),
        before: failedCalls,
        failure,
      }).toStrictEqual({
        after: ["base #2 → c", "add 2 to #8", "GitHub compared #2 with c in a stack"],
        before: [
          "unstack #7",
          "base #3 → a",
          "create stack 1,3",
          "GitHub compared #3 with a in a stack",
        ],
        failure: lost,
      });
    }));
});
