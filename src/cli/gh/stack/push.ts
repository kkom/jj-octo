import { Array as EffectArray, Console, Effect, Option } from "effect";

import type { Git, GitFailed } from "../../../clients/git";
import { GitHub } from "../../../clients/github/client";
import type { GitHubFailed } from "../../../clients/github/failure";
import type { Jj, JjFailed } from "../../../clients/jj";
import type { PrDescriptions } from "../../../clients/pr-descriptions";
import { IGNORE_CLAUDE_CODE_FOOTER, readSetting } from "../../../settings";
import { abandonedPullRequests, closeAbandoned } from "./abandoned";
import { autoMergePause, withAutoMergePaused } from "./auto-merge";
import { type BookmarkTargets, bookmarkTargets } from "./bookmark-targets";
import { downstackChanges, withoutConflicts } from "./chain";
import { anyOf, bookmarkRevset, bookmarksAt, type NotAStack, type StackChange } from "./changes";
import { type DescriptionConflict, descriptionsOf, syncDescription } from "./descriptions";
import { basesFor, mustDissolve, titleAndBody } from "./plan";
import { checkPush, pushAndRegister, recordAgreed, type SyncedChange } from "./push-and-register";
import type { NotCombined } from "./reconcile";
import { type SeveralStacks, stackContaining, unmergedOf } from "./stacks";
import { type BranchesDeleted, type ConflictsWithTrunk, syncStack } from "./sync-stack";
import { type TrunkMismatch, trunkAndDownstack } from "./trunk";
import { type WouldMerge, keepOthersOpen } from "./would-merge";

interface PushOptions {
  readonly trunk: string;
  /**
   * Whether new pull requests open as drafts. Where false, also marks existing drafts ready once
   * the stack is registered.
   */
  readonly draft: boolean;
  readonly overwriteDescriptions: boolean;
}

export type PushFailed =
  | DescriptionConflict
  | GitFailed
  | GitHubFailed
  | JjFailed
  | NotAStack
  | SeveralStacks
  | TrunkMismatch
  | WouldMerge;

export type SubmitFailed = BranchesDeleted | ConflictsWithTrunk | NotCombined | PushFailed;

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
    const bookmarks = EffectArray.map(stack, ({ bookmark }) => bookmark);
    const bases = basesFor(bookmarks, trunk);
    const targets = yield* bookmarkTargets;
    yield* keepOthersOpen(stack, targets);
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
    const open = EffectArray.getSomes(EffectArray.map(found, ({ pullRequest }) => pullRequest));
    // Before syncing descriptions, which can rewrite changes, so a failure changes nothing.
    const existing = yield* stackContaining(open);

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
          ? Option.none()
          : Option.some({
              pullRequest: pullRequest.value,
              unsent: yield* syncDescription(change, pullRequest.value, options),
            }),
      });
    }

    // Read again, since syncing descriptions rewrites changes.
    const syncedTargets = yield* bookmarkTargets;
    // Before anything changes on GitHub, so a change that jj won't push leaves GitHub as it was.
    yield* checkPush(bookmarks, syncedTargets);
    const moving = EffectArray.flatMap(found, ({ base, pullRequest }) =>
      Option.toArray(Option.filter(pullRequest, (current) => current.base !== base)),
    );
    const wanted = EffectArray.map(found, ({ pullRequest }) =>
      Option.map(pullRequest, ({ number }) => number),
    );
    const dissolve = mustDissolve(existing, wanted, moving.length > 0);
    const abandoned = yield* abandonedPullRequests(
      EffectArray.difference(
        unmergedOf(existing),
        EffectArray.map(open, ({ number }) => number),
      ),
      [...syncedTargets],
    );
    const pause = yield* autoMergePause({
      abandoned: EffectArray.map(abandoned, ({ pullRequest }) => pullRequest),
      bottom: EffectArray.head(found).pipe(
        Option.flatMap(({ pullRequest }) => pullRequest),
        Option.filter(({ base }) => base === trunk),
        Option.map(({ number }) => number),
      ),
      dissolve,
      stack: existing,
      // A pull request that stays outside a stack, on the trunk, keeps auto-merge.
      submitted: stack.length === 1 && Option.isNone(existing) && moving.length === 0 ? [] : open,
    });
    // Before the push, which starts workflows at once: their events hold the description GitHub has
    // by then.
    yield* sendDescriptions(changes, syncedTargets);
    yield* withAutoMergePaused(
      pause,
      // Closes the abandoned ones before the stack changes, so after a failure there the next submit
      // finds the same stack and closes the rest.
      closeAbandoned(abandoned).pipe(
        Effect.andThen(
          pushAndRegister(changes, {
            dissolve,
            draft,
            existing,
            moving,
            targets: syncedTargets,
            trunk,
          }),
        ),
      ),
    );
    // Last, so a failure here leaves every pull request open and the stack registered.
    if (!draft) {
      for (const { number } of EffectArray.filter(open, (pullRequest) => pullRequest.draft)) {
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
