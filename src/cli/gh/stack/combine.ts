import { Array as EffectArray, Console, Effect, String as EffectString } from "effect";

import { Jj, type JjFailed } from "../../../clients/jj";
import { formatJson } from "../../../json";
import type { BookmarkTargets } from "./bookmark-targets";
import { bookmarkRevset, changeRevset, commitsAt, logLines } from "./changes";

// Combines a local change with its GitHub branch after a fetch, for `sync` and `submit`.

/** Where a stack bookmark pointed before the fetch. */
export interface BookmarkBeforeFetch {
  /** The change id, which survives rewrites. */
  readonly change: string;
  /** Whether it's the working copy. */
  readonly editing: boolean;
  readonly local: string;
  readonly name: string;
  /** Its branch's commit, for a pushed bookmark. */
  readonly remote: string | undefined;
}

export const pushedOf = (
  bookmarks: readonly BookmarkBeforeFetch[],
): readonly BookmarkBeforeFetch[] =>
  EffectArray.filter(bookmarks, ({ remote }) => remote !== undefined);

// Top first, since folding GitHub's commits into a change rewrites everything above it. Bottom
// first, a commit GitHub added higher up would be rewritten too, and left as a change of its own.
export const bookmarksBeforeFetch = (
  revset: string,
  /** `bookmarkTargets`, read after the repository's last change. */
  targets: BookmarkTargets,
): Effect.Effect<readonly BookmarkBeforeFetch[], JjFailed, Jj> =>
  Effect.gen(function* () {
    const named = [...targets];
    const output = yield* logLines(
      `(${revset}) & bookmarks()`,
      String.raw`commit_id ++ "\t" ++ change_id ++ "\t" ++ current_working_copy ++ "\n"`,
    );
    return EffectArray.flatMap(
      EffectArray.reverse(output),
      (line): readonly BookmarkBeforeFetch[] => {
        const [commit, change = "", workingCopy] = EffectString.split(line, "\t");
        return EffectArray.map(
          EffectArray.filter(named, ([, { local }]) => local === commit),
          ([name, { origin }]) => ({
            change,
            editing: workingCopy === "true",
            local: commit,
            name,
            remote: origin,
          }),
        );
      },
    );
  });

/**
 * Returns the change's local commits. Leaves out the pushed commit, which the fetch can bring back,
 * and GitHub's copies, which can share the change id. With nothing else, returns the pushed commit
 * where the change still has it. Returns nothing where the bookmark already was on GitHub's commit.
 */
const localCommit = (change: string, remote: string, fetched: string) =>
  Effect.gen(function* () {
    const commits = yield* commitsAt(changeRevset(change));
    const local = EffectArray.filter(commits, (commit) => commit !== remote && commit !== fetched);
    if (local.length === 0) {
      return commits.includes(remote) ? [remote] : [];
    }
    return local;
  });

/**
 * Makes the local change and its GitHub branch one change again after a fetch, and returns whether
 * it could. The local change stays its pull request's one change, and nothing GitHub has is
 * dropped. The fetch moves the bookmark to GitHub's commit where the local change was untouched,
 * and conflicts it where both sides changed.
 */
export const combine = (
  { change, editing, local: localBefore, name, remote }: BookmarkBeforeFetch,
  fetched: string | undefined,
  // The changes to leave in place, as `Reconciliation.skipped` says.
  skipped: string,
): Effect.Effect<boolean, JjFailed, Jj> =>
  Effect.gen(function* () {
    const jj = yield* Jj;
    // Never pushed, unchanged on GitHub, or deleted there, as a merged branch is.
    if (remote === undefined || fetched === undefined || fetched === remote) {
      return true;
    }
    const [local, ...others] = yield* localCommit(change, remote, fetched);
    if (local === undefined) {
      return true;
    }
    if (others.length > 0) {
      return false;
    }
    // Jj parses this name as a revset symbol, which can be a string, and not as a string pattern.
    const keepLocal = jj.run([
      "bookmark",
      "set",
      formatJson(name),
      "-r",
      local,
      "--allow-backwards",
    ]);
    // GitHub's commits the local change now replaces, which would otherwise show as a second copy.
    // What another bookmark holds above the pushed commit stays, such as GitHub's rewrite of the
    // branch below, where the fetch moved that bookmark.
    const held = `::(bookmarks() ~ ${bookmarkRevset(name)}) ~ ::${remote}`;
    const dropCopies = jj.run([
      "abandon",
      `((::${fetched} | ::${remote}) & mutable()) ~ ::${bookmarkRevset(name)} ~ (${held}) ~ (${skipped})`,
    ]);

    if ((yield* commitsAt(`${remote} & ::${fetched}`)).length > 0) {
      yield* keepLocal;
      yield* jj.run([
        "squash",
        "--from",
        `(${remote}..${fetched}) & mutable()`,
        "--into",
        local,
        "--use-destination-message",
      ]);
      yield* dropCopies;
      yield* Console.error(`folded what GitHub added to ${name} into its change`);
      return true;
    }

    // From here GitHub rewrote the branch: its commit doesn't contain the pushed one.
    if (localBefore === remote) {
      yield* jj.run(["rebase", "--source", `children(${local})`, "--destination", fetched]);
      // Abandoning the working copy would start a new one on the parent, off the stack.
      if (editing) {
        yield* jj.run(["edit", fetched]);
      }
      yield* jj.run(["abandon", local]);
      yield* Console.error(`took GitHub's rewritten ${name}, which wasn't changed locally`);
      return true;
    }
    const added = yield* jj.read(["interdiff", "--from", remote, "--to", fetched, "--summary"]);
    if (EffectString.trim(added) === "") {
      yield* keepLocal;
      yield* dropCopies;
      yield* Console.error(`kept the local ${name}, which GitHub had only rebased`);
      return true;
    }
    return false;
  });
