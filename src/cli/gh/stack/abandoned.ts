import { Array as EffectArray, Console, Effect, Option } from "effect";

import { GitHub } from "../../../clients/github/client";
import type { GitHubFailed } from "../../../clients/github/failure";
import type { PullRequest, PullRequestNumber } from "../../../clients/github/types";
import type { Jj, JjFailed } from "../../../clients/jj";
import type { BookmarkTarget } from "./bookmark-targets";
import { anyOf, changeIdsAt, changeRevset } from "./changes";

export const CLOSED_COMMENT =
  "Closed by jj-octo, since this pull request's change was abandoned. Reopen it to keep it.";

// Bookmarks deleted here whose tracked `origin` branch is on a change with no visible commit, as
// `jj abandon` leaves them.
const abandonedBookmarks = (targets: readonly (readonly [string, BookmarkTarget])[]) =>
  Effect.gen(function* () {
    const candidates = EffectArray.flatMap(targets, ([name, { deleted, originChange, tracked }]) =>
      deleted && tracked && originChange !== undefined ? [{ change: originChange, name }] : [],
    );
    if (candidates.length === 0) {
      return [];
    }
    const visibleIds = yield* changeIdsAt(
      anyOf(EffectArray.map(candidates, ({ change }) => changeRevset(change))),
    );
    const visible = new Set(visibleIds);
    return EffectArray.map(
      EffectArray.filter(candidates, ({ change }) => !visible.has(change)),
      ({ name }) => name,
    );
  });

interface Abandoned {
  readonly bookmark: string;
  readonly pullRequest: PullRequest;
}

/**
 * The open pull requests of the changes abandoned here, among `left`: the pull requests that the
 * pushed stack no longer holds.
 */
export const abandonedPullRequests = (
  left: readonly PullRequestNumber[],
  targets: readonly (readonly [string, BookmarkTarget])[],
): Effect.Effect<readonly Abandoned[], GitHubFailed | JjFailed, GitHub | Jj> =>
  Effect.gen(function* () {
    if (left.length === 0) {
      return [];
    }
    const github = yield* GitHub;
    const bookmarks = yield* abandonedBookmarks(targets);
    const open = yield* Effect.forEach(
      bookmarks,
      (bookmark) =>
        github
          .openPullRequest(bookmark)
          .pipe(Effect.map(Option.map((pullRequest) => ({ bookmark, pullRequest })))),
      { concurrency: "unbounded" },
    );
    return EffectArray.filter(EffectArray.getSomes(open), ({ pullRequest }) =>
      left.includes(pullRequest.number),
    );
  });

export const closeAbandoned = (
  abandoned: readonly Abandoned[],
): Effect.Effect<void, GitHubFailed, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    for (const {
      bookmark,
      pullRequest: { number },
    } of abandoned) {
      yield* github.closePullRequest(number);
      yield* Console.error(`closed #${number}, since the change of ${bookmark} was abandoned`);
      yield* github.commentOnPullRequest(number, CLOSED_COMMENT);
    }
  });
