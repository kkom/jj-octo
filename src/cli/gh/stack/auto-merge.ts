import { Array as EffectArray, Console, Effect, Exit, Filter, Option } from "effect";

import { GitHub } from "../../../clients/github/client";
import type { GitHubFailed } from "../../../clients/github/failure";
import {
  type MergeMethod,
  numbered,
  type PullRequest,
  type PullRequestNumber,
  type RemoteStack,
} from "../../../clients/github/types";
import { unmergedOf } from "./stacks";

// GitHub turns a stack's auto-merge off when it dissolves the stack. Outside a stack, a pull
// request with auto-merge on can't go into one, and GitHub merges it once it's based on another
// change's branch, which has no merge requirements. So submit turns auto-merge off for that pull
// request first. After the stack is registered, submit turns auto-merge on again.

/** A pull request, and the method auto-merge merges it with. */
interface AutoMerging {
  readonly method: MergeMethod;
  readonly number: PullRequestNumber;
}

/** What a submit does to auto-merge. */
interface AutoMergePause {
  /** The bottom change's pull request, if it was based on the trunk. */
  readonly bottom: Option.Option<PullRequestNumber>;
  /** The pull requests that auto-merge covered, and no longer does. */
  readonly lost: readonly AutoMerging[];
  /** The pull requests it was on for. */
  readonly on: readonly AutoMerging[];
  /** The stack before the submit. */
  readonly stack: Option.Option<RemoteStack>;
}

const without = EffectArray.differenceWith<AutoMerging>((a, b) => a.number === b.number);

const autoMerging = (
  pullRequests: readonly Pick<PullRequest, "autoMerge" | "number">[],
): readonly AutoMerging[] =>
  EffectArray.flatMap(pullRequests, ({ autoMerge, number }) =>
    Option.toArray(Option.map(autoMerge, (method) => ({ method, number }))),
  );

// The pull requests that auto-merge covers: each it's on for, and those below that in its stack.
const coveredBy = (
  on: readonly AutoMerging[],
  stack: Option.Option<RemoteStack>,
): readonly AutoMerging[] => {
  const stacked = unmergedOf(stack);
  return EffectArray.flatMap(on, ({ method, number: top }) =>
    EffectArray.map([...stacked.slice(0, Math.max(0, stacked.indexOf(top))), top], (number) => ({
      method,
      number,
    })),
  );
};

/** `submitted` are the submitted changes' open pull requests that the submit can change. */
export const autoMergePause = ({
  abandoned,
  bottom,
  dissolve,
  stack,
  submitted,
}: Pick<AutoMergePause, "bottom" | "stack"> & {
  readonly abandoned: readonly PullRequest[];
  /** Whether the submit dissolves the stack. */
  readonly dissolve: boolean;
  readonly submitted: readonly PullRequest[];
}): Effect.Effect<AutoMergePause, GitHubFailed, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const closing = EffectArray.map(abandoned, ({ number }) => number);
    // The stack's other pull requests, which lose auto-merge with it.
    const others = yield* Effect.forEach(
      dissolve
        ? EffectArray.difference(unmergedOf(stack), [
            ...EffectArray.map(submitted, ({ number }) => number),
            ...closing,
          ])
        : [],
      (number) => Effect.map(github.autoMergeOf(number), (autoMerge) => ({ autoMerge, number })),
      { concurrency: "unbounded" },
    );
    const on = autoMerging([...submitted, ...others, ...abandoned]);
    // The submit leaves it on only in a stack it keeps, for a pull request it doesn't close.
    const losing = EffectArray.filter(
      on,
      ({ number }) => dissolve || closing.includes(number) || !unmergedOf(stack).includes(number),
    );
    return {
      bottom,
      lost: EffectArray.filter(coveredBy(losing, stack), ({ number }) => !closing.includes(number)),
      on,
      stack,
    };
  });

export const STILL_OFF =
  "auto-merge was on for these pull requests, and submit left it off; turn it on again on their GitHub pages:";

const warnStillOff = (reasons: readonly string[]) =>
  reasons.length === 0
    ? Effect.void
    : Console.error(EffectArray.join([STILL_OFF, ...reasons], "\n"));

const numbersOf = (pullRequests: readonly AutoMerging[]): string =>
  numbered(EffectArray.map(pullRequests, ({ number }) => number));

// Turns auto-merge on for the last of the pull requests. Returns why it's still off, if it is.
const turnOn = (
  pullRequests: readonly AutoMerging[],
): Effect.Effect<readonly string[], never, GitHub> =>
  Option.match(EffectArray.last(pullRequests), {
    onNone: () => Effect.succeed([]),
    onSome: ({ method, number }) =>
      GitHub.use((github) => github.enableAutoMerge(number, method)).pipe(
        Effect.andThen(Console.error(`turned auto-merge on again for ${numbersOf(pullRequests)}`)),
        Effect.as([]),
        Effect.catch(({ message }) => Effect.succeed([`${numbersOf(pullRequests)}: ${message}`])),
      ),
  });

const turnOff = ({ on, stack }: AutoMergePause) =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    for (const { number } of EffectArray.filter(
      on,
      (one) => !unmergedOf(stack).includes(one.number),
    )) {
      yield* github.disableAutoMerge(number);
      yield* Console.error(`turned auto-merge off for #${number} while the stack changes`);
    }
  });

// Turns auto-merge on up to the first submitted pull request that it didn't cover. Above that one,
// it would also merge a pull request that nobody turned it on for.
const resume = ({ lost, on, stack }: AutoMergePause, submitted: readonly PullRequestNumber[]) =>
  Effect.gen(function* () {
    const covered = coveredBy(on, stack);
    const lowest = EffectArray.takeWhileFilter(
      submitted,
      Filter.fromPredicateOption((number: PullRequestNumber) =>
        EffectArray.findFirst(covered, (one) => one.number === number),
      ),
    );
    const left = without(lost, lowest);
    yield* warnStillOff([
      ...(left.length < lost.length ? yield* turnOn(lowest) : []),
      ...EffectArray.map(left, ({ number }) =>
        submitted.includes(number)
          ? `#${number}: it would also merge a pull request below that had it off`
          : `#${number}: it isn't in the submitted stack`,
      ),
    ]);
  });

// Where GitHub still has the stack, turns auto-merge on in the stack. Otherwise turns it on only
// for `bottom`, since GitHub would merge another pull request into the branch below, or its old
// commits into the trunk.
const resumeAfterFailure = ({ bottom, lost, on, stack }: AutoMergePause) =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    // The submit can fail before it turns auto-merge off or closes an abandoned pull request.
    const stillOn = yield* Effect.filter(
      on,
      ({ number }) => Effect.map(github.autoMergeOf(number), Option.isSome),
      { concurrency: "unbounded" },
    );
    const off = without(lost, coveredBy(stillOn, stack));
    const stacked = EffectArray.filter(off, ({ number }) => unmergedOf(stack).includes(number));
    const registered = yield* Option.match(EffectArray.head(stacked), {
      onNone: () => Effect.succeedNone,
      onSome: ({ number }) => github.stackOf(number),
    });
    // The submit can also be interrupted after it registers another stack. GitHub can also keep only
    // a part of the stack, such as a pull request queued for merge.
    const kept = Option.filter(registered, (now) =>
      Option.exists(stack, (before) => before.number === now.number),
    );
    const inStack = EffectArray.filter(stacked, ({ number }) => unmergedOf(kept).includes(number));
    const alone = EffectArray.filter(without(off, inStack), ({ number }) =>
      Option.contains(bottom, number),
    );
    yield* warnStillOff([
      ...(yield* turnOn(inStack)),
      ...(yield* turnOn(alone)),
      ...EffectArray.map(
        without(off, [...inStack, ...alone]),
        ({ number }) => `#${number}: the submit failed before it registered the stack`,
      ),
    ]);
  }).pipe(Effect.catch(({ message }) => warnStillOff([`${numbersOf(lost)}: ${message}`])));

/**
 * Turns auto-merge off where `change` needs that, and on again after it, for the pull requests that
 * `change` returns, bottom to top. Prints where auto-merge is still off. Finishes even where
 * `change` fails or is interrupted.
 */
export const withAutoMergePaused = <E, R>(
  pause: AutoMergePause,
  change: Effect.Effect<readonly PullRequestNumber[], E, R>,
): Effect.Effect<void, E | GitHubFailed, GitHub | R> =>
  pause.lost.length === 0
    ? Effect.asVoid(change)
    : turnOff(pause).pipe(
        Effect.andThen(change),
        Effect.onExit(
          Exit.match({
            onFailure: () => resumeAfterFailure(pause),
            onSuccess: (submitted) => resume(pause, submitted),
          }),
        ),
        Effect.asVoid,
      );
