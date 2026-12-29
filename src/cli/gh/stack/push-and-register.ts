import { Array as EffectArray, Console, Effect, Option } from "effect";

import { GitHub } from "../../../clients/github/client";
import type { GitHubFailed } from "../../../clients/github/failure";
import type { PullRequest, PullRequestNumber, RemoteStack } from "../../../clients/github/types";
import { Jj, type JjFailed } from "../../../clients/jj";
import { PrDescriptions } from "../../../clients/pr-descriptions";
import type { BookmarkTargets } from "./bookmark-targets";
import { exactPattern, type StackChange } from "./changes";
import { titleAndBody } from "./plan";
import { register } from "./stacks";
import { splitTrailers } from "./trailers";

interface SyncedPullRequest {
  readonly pullRequest: PullRequest;
  /** The change's description, where GitHub lacks it. */
  readonly unsent: Option.Option<string>;
}

export interface SyncedChange {
  readonly base: string;
  readonly change: StackChange;
  readonly open: Option.Option<SyncedPullRequest>;
}

/** Records an agreed description, for the commit that its bookmark has in `targets`. */
export const recordAgreed = (
  targets: BookmarkTargets,
  agreed: {
    readonly bookmark: string;
    readonly description: string;
    readonly pullRequest: PullRequestNumber;
  },
): Effect.Effect<void, never, PrDescriptions> =>
  PrDescriptions.use((records) =>
    records.write({ ...agreed, commit: targets.get(agreed.bookmark)?.local ?? "" }),
  );

// The user's `git.push` can name another remote. Their `git.confirm-before-push` can make jj ask a
// question that nobody can answer here, and then push nothing without failing.
const pushToOrigin = (bookmarks: readonly string[]) => [
  "git",
  "push",
  "--remote",
  "origin",
  "--config",
  'git.confirm-before-push="never"',
  // So jj pushes the commits that `bookmarkTargets` read, also where a file changed since. With it,
  // jj leaves git's `origin/<branch>` as it was: see `updateGitBranches`.
  "--ignore-working-copy",
  ...EffectArray.flatMap(bookmarks, (bookmark) => ["--bookmark", exactPattern(bookmark)]),
];

// Jj updates the git repository it shares in any command without `--ignore-working-copy`. Until then,
// git shows the pushed commits as unpushed.
const updateGitBranches = Jj.use((jj) => jj.read(["git", "export"])).pipe(Effect.ignore);

/**
 * Fails where jj wouldn't push one of the bookmarks, such as one whose change has no description.
 * Makes each one track its `origin` branch, which a push needs.
 */
export const checkPush = (
  bookmarks: readonly string[],
  targets: BookmarkTargets,
): Effect.Effect<void, JjFailed, Jj> =>
  Effect.gen(function* () {
    const jj = yield* Jj;
    const untracked = EffectArray.filter(bookmarks, (name) => targets.get(name)?.tracked !== true);
    if (untracked.length > 0) {
      yield* jj.run([
        "bookmark",
        "track",
        "--ignore-working-copy",
        ...EffectArray.map(untracked, (bookmark) => exactPattern(bookmark)),
        "--remote",
        "origin",
      ]);
    }
    yield* jj.read([...pushToOrigin(bookmarks), "--dry-run"]);
  });

/**
 * Pushes the changes, opens or updates their pull requests, and registers them as one GitHub stack.
 * With `dissolve`, dissolves the `existing` one first. Returns the pull requests, bottom to top.
 */
export const pushAndRegister = (
  changes: readonly SyncedChange[],
  {
    dissolve,
    draft,
    existing,
    moving,
    targets,
    trunk,
  }: {
    readonly dissolve: boolean;
    readonly draft: boolean;
    readonly existing: Option.Option<RemoteStack>;
    /** The open pull requests whose base changes. */
    readonly moving: readonly PullRequest[];
    readonly targets: BookmarkTargets;
    readonly trunk: string;
  },
): Effect.Effect<
  readonly PullRequestNumber[],
  GitHubFailed | JjFailed,
  GitHub | Jj | PrDescriptions
> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const jj = yield* Jj;
    const bookmarks = EffectArray.map(changes, ({ change }) => change.bookmark);
    if (dissolve && Option.isSome(existing)) {
      yield* github.unstack(existing.value.number);
      yield* Console.error(`dissolved stack #${existing.value.number}`);
    }

    // GitHub closes a pull request as merged once its base contains its head, as after pushing one
    // moved below its old base. Basing it on the trunk first prevents this, since its branch has
    // commits the trunk lacks.
    for (const { number } of EffectArray.filter(moving, ({ base }) => base !== trunk)) {
      yield* github.setBase(number, trunk);
    }
    const moved = new Set(EffectArray.map(moving, ({ number }) => number));

    yield* jj.run(pushToOrigin(bookmarks));

    const numbers = [];
    for (const { base, change, open } of changes) {
      if (Option.isNone(open)) {
        const created = yield* github.createPullRequest({
          ...titleAndBody(splitTrailers(change.description).message),
          base,
          draft,
          head: change.bookmark,
        });
        yield* Console.error(`opened #${created} for ${change.bookmark}`);
        yield* recordAgreed(targets, {
          bookmark: change.bookmark,
          description: change.description,
          pullRequest: created,
        });
        numbers.push(created);
      } else {
        const { number } = open.value.pullRequest;
        if (moved.has(number) && base !== trunk) {
          yield* github.setBase(number, base);
        }
        numbers.push(number);
      }
    }

    yield* register(dissolve ? Option.none() : existing, numbers);
    return numbers;
  }).pipe(Effect.ensuring(updateGitBranches));
