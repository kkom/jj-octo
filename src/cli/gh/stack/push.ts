import { Array as EffectArray, Console, Effect, Option } from "effect";

import type { Git, GitFailed } from "../../../clients/git";
import { GitHub } from "../../../clients/github/client";
import type { GitHubFailed } from "../../../clients/github/failure";
import type { PullRequest, PullRequestNumber } from "../../../clients/github/types";
import { Jj, type JjFailed } from "../../../clients/jj";
import { PrDescriptions } from "../../../clients/pr-descriptions";
import { IGNORE_CLAUDE_CODE_FOOTER, readSetting } from "../../../settings";
import { closeAbandoned } from "./abandoned";
import { type BookmarkTargets, bookmarkTargets } from "./bookmark-targets";
import { downstackChanges, withoutConflicts } from "./chain";
import {
  anyOf,
  bookmarkRevset,
  bookmarksAt,
  exactPattern,
  type NotAStack,
  type StackChange,
} from "./changes";
import { type DescriptionConflict, descriptionsOf, syncDescription } from "./descriptions";
import { basesFor, mustDissolve, titleAndBody } from "./plan";
import type { NotCombined } from "./reconcile";
import { register, type SeveralStacks, stackContaining } from "./stacks";
import { type BranchesDeleted, type ConflictsWithTrunk, syncStack } from "./sync-stack";
import { splitTrailers } from "./trailers";
import { type TrunkMismatch, trunkAndDownstack } from "./trunk";

interface PushOptions {
  readonly trunk: string;
  /**
   * Whether new pull requests open as drafts. Where false, also marks existing drafts ready once
   * the stack is registered.
   */
  readonly draft: boolean;
  readonly overwriteDescriptions: boolean;
}

interface SyncedPullRequest {
  readonly pullRequest: PullRequest;
  /** The change's description, where GitHub lacks it. */
  readonly unsent: Option.Option<string>;
}

interface SyncedChange {
  readonly base: string;
  readonly change: StackChange;
  readonly open: Option.Option<SyncedPullRequest>;
}

export type PushFailed =
  | DescriptionConflict
  | GitFailed
  | GitHubFailed
  | JjFailed
  | NotAStack
  | SeveralStacks
  | TrunkMismatch;

export type SubmitFailed = BranchesDeleted | ConflictsWithTrunk | NotCombined | PushFailed;

/** Records an agreed description, for the commit that its bookmark has in `targets`. */
const recordAgreed = (
  targets: BookmarkTargets,
  agreed: {
    readonly bookmark: string;
    readonly description: string;
    readonly pullRequest: PullRequestNumber;
  },
) =>
  PrDescriptions.use((records) =>
    records.write({ ...agreed, commit: targets.get(agreed.bookmark)?.local ?? "" }),
  );

/**
 * Updates the open pull requests whose description GitHub lacks. Records each one at once, so
 * where the submit then fails, the next one doesn't take the text on GitHub for an edit made there.
 */
const sendDescriptions = (changes: readonly SyncedChange[], targets: BookmarkTargets) =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    for (const { change, open } of changes) {
      if (Option.isSome(open) && Option.isSome(open.value.unsent)) {
        const { number } = open.value.pullRequest;
        const { value: description } = open.value.unsent;
        yield* github.setDescription(number, titleAndBody(description));
        yield* Console.error(`updated the description of #${number}`);
        yield* recordAgreed(targets, {
          bookmark: change.bookmark,
          description,
          pullRequest: number,
        });
      }
    }
  });

export const push = (
  stack: readonly StackChange[],
  { draft, overwriteDescriptions, trunk }: PushOptions,
): Effect.Effect<void, PushFailed, Git | GitHub | Jj | PrDescriptions> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const jj = yield* Jj;
    const bookmarks = EffectArray.map(stack, ({ bookmark }) => bookmark);
    const bases = basesFor(bookmarks, trunk);
    const targets = yield* bookmarkTargets;
    // `jj config list` doesn't snapshot the working copy, so it can run beside `jj log`.
    const [found, pushedDescriptions, ignoreClaudeCodeFooter] = yield* Effect.all(
      [
        Effect.forEach(
          stack,
          (change, index) =>
            github
              .openPullRequest(change.bookmark)
              .pipe(
                Effect.map((pullRequest) => ({ base: bases[index] ?? trunk, change, pullRequest })),
              ),
          { concurrency: "unbounded" },
        ),
        descriptionsOf(
          EffectArray.flatMap(bookmarks, (bookmark) =>
            Option.toArray(Option.fromUndefinedOr(targets.get(bookmark)?.origin)),
          ),
        ),
        readSetting(IGNORE_CLAUDE_CODE_FOOTER),
      ],
      { concurrency: "unbounded" },
    );
    // Before syncing descriptions, which can rewrite changes, so a failure changes nothing.
    const openNumbers = EffectArray.flatMap(found, ({ pullRequest }) =>
      Option.toArray(Option.map(pullRequest, ({ number }) => number)),
    );
    const existing = yield* stackContaining(openNumbers);

    // Before anything changes on GitHub, so a description conflict stops the whole submit. One at a
    // time, since rewording a change rewrites those above it.
    const changes: SyncedChange[] = [];
    for (const { base, change, pullRequest } of found) {
      const pushed = targets.get(change.bookmark)?.origin;
      const options = {
        ignoreClaudeCodeFooter,
        overwriteDescriptions,
        pushedCommit: pushed,
        pushedDescription:
          (pushed === undefined ? undefined : pushedDescriptions.get(pushed)) ?? "",
      };
      changes.push({
        base,
        change,
        open: Option.isNone(pullRequest)
          ? Option.none<SyncedPullRequest>()
          : Option.some({
              pullRequest: pullRequest.value,
              unsent: yield* syncDescription(change, pullRequest.value, options),
            }),
      });
    }

    // Before the stack changes, so after a failure here the next submit finds the same stack and
    // closes the rest.
    yield* closeAbandoned(
      Option.match(existing, {
        onNone: () => [],
        onSome: ({ unmerged }) =>
          EffectArray.filter(unmerged, (number) => !openNumbers.includes(number)),
      }),
      [...targets],
    );

    // Read again, since syncing descriptions rewrites changes.
    const syncedTargets = yield* bookmarkTargets;
    // Before the push, which starts workflows at once: their events hold the description GitHub has
    // by then.
    yield* sendDescriptions(changes, syncedTargets);

    // Dissolves a stack that `mustDissolve` says doesn't fit.
    const moving = EffectArray.flatMap(changes, ({ base, open }) =>
      Option.isSome(open) && open.value.pullRequest.base !== base ? [open.value.pullRequest] : [],
    );
    const wanted = EffectArray.map(changes, ({ open }) =>
      Option.map(open, ({ pullRequest }) => pullRequest.number),
    );
    const dissolve = mustDissolve(existing, wanted, moving.length > 0);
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

    // Jj creates a remote branch only for a bookmark that tracks it.
    const untracked = EffectArray.filter(bookmarks, (name) => targets.get(name)?.tracked !== true);
    if (untracked.length > 0) {
      yield* jj.run([
        "bookmark",
        "track",
        ...EffectArray.map(untracked, (bookmark) => exactPattern(bookmark)),
        "--remote",
        "origin",
      ]);
    }
    yield* jj.run([
      "git",
      "push",
      ...EffectArray.flatMap(bookmarks, (bookmark) => ["--bookmark", exactPattern(bookmark)]),
    ]);

    const numbers = [];
    const drafts = [];
    for (const { base, change, open } of changes) {
      if (Option.isNone(open)) {
        const created = yield* github.createPullRequest({
          ...titleAndBody(splitTrailers(change.description).message),
          base,
          draft,
          head: change.bookmark,
        });
        yield* Console.error(`opened #${created} for ${change.bookmark}`);
        yield* recordAgreed(syncedTargets, {
          bookmark: change.bookmark,
          description: change.description,
          pullRequest: created,
        });
        numbers.push(created);
      } else {
        const { draft: isDraft, number } = open.value.pullRequest;
        if (moved.has(number) && base !== trunk) {
          yield* github.setBase(number, base);
        }
        numbers.push(number);
        if (isDraft) {
          drafts.push(number);
        }
      }
    }

    yield* register(dissolve ? Option.none() : existing, numbers);
    // Last, so a failure here leaves every pull request open and the stack registered.
    if (!draft) {
      for (const number of drafts) {
        yield* github.markReadyForReview(number);
        yield* Console.error(`published #${number}`);
      }
    }
  });

export const submit = (
  revision: string,
  options: Omit<PushOptions, "trunk">,
): Effect.Effect<void, SubmitFailed, Git | GitHub | Jj | PrDescriptions> =>
  Effect.gen(function* () {
    // Read first, so a non-stack fails before the sync rewrites anything.
    const { downstack, trunk } = yield* trunkAndDownstack(downstackChanges(revision));
    yield* syncStack(revision, trunk);
    // The sync can drop merged changes and replace others with GitHub's, so the stack is found
    // again by its bookmarks; the highest left is its top.
    const left = yield* bookmarksAt(
      anyOf(EffectArray.map(downstack, ({ bookmark }) => bookmarkRevset(bookmark))),
    );
    const top = EffectArray.findLast(downstack, ({ bookmark }) => left.includes(bookmark));
    if (Option.isNone(top)) {
      yield* Console.error(`nothing left to submit: the sync left no bookmark of the stack`);
      return;
    }
    // The sync's checks match conflicts by change id, so they can miss one on a divergent change.
    const synced = yield* downstackChanges(bookmarkRevset(top.value.bookmark)).pipe(
      Effect.flatMap(withoutConflicts),
    );
    yield* push(synced, { ...options, trunk });
  });
