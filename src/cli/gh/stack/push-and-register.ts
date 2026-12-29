import { Array as EffectArray, Console, Effect, Filter, Option } from "effect";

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

/** Whether the change has an open pull request whose base changes. */
export const baseMoves = ({ base, open }: SyncedChange): boolean =>
  Option.exists(open, ({ pullRequest }) => pullRequest.base !== base);

/** The number of the change's open pull request. */
export const numberOf = ({ open }: SyncedChange): Option.Option<PullRequestNumber> =>
  Option.map(open, ({ pullRequest }) => pullRequest.number);

// Splits the changes, bottom to top, before each one whose pull request's base changes, and before
// and after each `parked` one.
const pushSteps = (
  changes: readonly SyncedChange[],
  parked: readonly SyncedChange[],
): readonly EffectArray.NonEmptyReadonlyArray<SyncedChange>[] =>
  EffectArray.chop(changes, ([bottom, ...above]) => {
    const [step, rest] = parked.includes(bottom)
      ? [[], above]
      : EffectArray.span(above, (change) => !baseMoves(change) && !parked.includes(change));
    return [[bottom, ...step], rest];
  });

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
 * Pushes the changes, opens their missing pull requests, and registers them as one GitHub stack.
 * With `dissolve`, dissolves the `existing` one first. Returns the pull requests, bottom to top.
 *
 * A push starts workflows at once, and they compare the pull request with the base it has then. So
 * a pull request gets its new base and its place in the stack before its branch is pushed. GitHub
 * rejects a base that contains the pull request's head. After two changes swap places, the branch
 * that is now below contains it until it's pushed too, so the branches are pushed from the bottom.
 */
export const pushAndRegister = (
  changes: readonly SyncedChange[],
  {
    dissolve,
    draft,
    existing,
    targets,
    trunk,
  }: {
    readonly dissolve: boolean;
    readonly draft: boolean;
    readonly existing: Option.Option<RemoteStack>;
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

    const setBase = (change: SyncedChange, base: string) =>
      Option.match(numberOf(change), {
        onNone: () => Effect.void,
        onSome: (number) => github.setBase(number, base),
      });

    // Where a bookmark moved up, its pushed commit can now be a change below. GitHub rejects a base
    // that contains that commit, and closes the pull request as merged once its own base does. So
    // the pull request is based on the trunk until its branch is pushed.
    const commits = EffectArray.map(bookmarks, (bookmark) => targets.get(bookmark)?.local ?? "");
    const parked = EffectArray.filter(changes, ({ open }, index) =>
      Option.exists(open, ({ pullRequest }) => commits.slice(0, index).includes(pullRequest.head)),
    );
    for (const change of parked) {
      if (Option.exists(change.open, ({ pullRequest }) => pullRequest.base !== trunk)) {
        yield* setBase(change, trunk);
      }
    }

    // Returns the change's pull request, and opens it first where there is none.
    const opened = ({ base, change, open }: SyncedChange) =>
      Effect.gen(function* () {
        if (Option.isSome(open)) {
          return open.value.pullRequest.number;
        }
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
        return created;
      });

    let stack = dissolve ? Option.none<RemoteStack>() : existing;
    const numbers: PullRequestNumber[] = [];
    for (const step of pushSteps(changes, parked)) {
      const [bottom] = step;
      const isParked = parked.includes(bottom);
      if (!isParked) {
        if (baseMoves(bottom)) {
          yield* setBase(bottom, bottom.base);
        }
        const open = EffectArray.takeWhileFilter(step, Filter.fromPredicateOption(numberOf));
        stack = yield* register(stack, [...numbers, ...open]);
      }
      yield* jj.run(pushToOrigin(EffectArray.map(step, ({ change }) => change.bookmark)));
      if (isParked) {
        yield* setBase(bottom, bottom.base);
      }
      const submitted = yield* Effect.forEach(step, opened, { concurrency: 1 });
      numbers.push(...submitted);
    }
    yield* register(stack, numbers);
    return numbers;
  }).pipe(Effect.ensuring(updateGitBranches));
