import {
  Array as EffectArray,
  Clock,
  Effect,
  Option,
  Record as EffectRecord,
  Ref,
  Result,
} from "effect";

import type { GitHub } from "../clients/github/client";
import { GitHubFailed } from "../clients/github/failure";
import {
  numbered,
  type PullRequestNumber,
  PullRequestNumberSchema,
  StackNumberSchema,
  WorkflowRunIdSchema,
} from "../clients/github/types";
import { fakeAutoMergeRequests } from "./fake-auto-merge";
import {
  canStack,
  containsHead,
  inAStack,
  lacksBranch,
  openNumbered,
  rejected,
  stackHolding,
  type State,
  updateOpen,
  withAutoMerge,
} from "./fake-github-state";

/** The number of the first pull request the fake opens. */
const FIRST_CREATED = 99;

const listed = (pullRequests: readonly PullRequestNumber[]) =>
  EffectArray.join(EffectArray.map(pullRequests, String), ",");

/** The `GitHub` client of the fake GitHub. */
export const fakeGitHubClient = (state: Ref.Ref<State>): GitHub["Service"] => {
  const read = <A>(f: (current: State) => A) => Effect.map(Ref.get(state), f);
  const record = (call: string, update: (current: State) => State = (current) => current) =>
    Ref.update(state, (current) => ({ ...update(current), calls: [...current.calls, call] }));
  const onMerge = (number: PullRequestNumber) =>
    Effect.flatMap(Ref.get(state), ({ options }) => options.onMerge?.(number) ?? Effect.void);
  return {
    ...fakeAutoMergeRequests(state, record),
    addToStack: (number, pullRequests) =>
      Effect.flatMap(Ref.get(state), (before) => {
        const target = EffectArray.findFirst(before.stacks, (stack) => stack.number === number);
        if (Option.isNone(target)) {
          return rejected(`POST /stacks/${number}/add`, 404);
        }
        if (!canStack(before, pullRequests, target.value.unmerged)) {
          return rejected(`POST /stacks/${number}/add`, 422);
        }
        return record(`add ${listed(pullRequests)} to #${number}`, (current) => ({
          ...current,
          stacks: EffectArray.map(current.stacks, (stack) =>
            stack.number === number
              ? { ...stack, unmerged: [...stack.unmerged, ...pullRequests] }
              : stack,
          ),
        }));
      }),
    approvedPullRequests: (pullRequests) =>
      read(
        ({ options: { approved = [] } }) =>
          new Set(
            EffectArray.filter(
              EffectArray.map(pullRequests, ({ number }) => number),
              (number) => approved.includes(number),
            ),
          ),
      ),
    cancelRun: (run) =>
      Effect.flatMap(Ref.get(state), ({ options: { runs = {} } }) => {
        const found = EffectArray.findFirst(
          EffectRecord.values(runs).flat(),
          ({ id }) => id === run,
        );
        const failed = (status: number) => rejected(`cancel run ${run}`, status);
        if (Option.isNone(found)) {
          return failed(404);
        }
        if (found.value.cancelForbidden === true) {
          return failed(403);
        }
        return found.value.completed
          ? Effect.succeed("finished" as const)
          : record(`cancel run ${run}`).pipe(Effect.as("cancelled" as const));
      }),
    closePullRequest: (number) =>
      Effect.flatMap(Ref.get(state), ({ options: { closeForbidden = false } }) =>
        closeForbidden
          ? rejected(`PATCH /pulls/${number}`, 403)
          : record(`close #${number}`, (current) => ({
              ...current,
              open: EffectRecord.filter(
                current.open,
                (pullRequest) => pullRequest.number !== number,
              ),
            })),
      ),
    commentOnPullRequest: (number, body) =>
      Effect.flatMap(Ref.get(state), ({ options: { commentForbidden = false } }) =>
        commentForbidden
          ? rejected(`POST /issues/${number}/comments`, 403)
          : record(`comment on #${number}: ${body}`),
      ),
    createPullRequest: ({ base, body, draft, head, title }) =>
      Effect.flatMap(Ref.get(state), ({ created, options: { createForbidden = false } }) => {
        if (createForbidden) {
          return rejected("POST /pulls", 403);
        }
        const number = PullRequestNumberSchema.make(FIRST_CREATED + created);
        return record(`open ${head} on ${base}${draft ? " as a draft" : ""}`, (current) => ({
          ...current,
          created: current.created + 1,
          open: {
            ...current.open,
            [head]: {
              autoMerge: Option.none(),
              base,
              body,
              draft,
              head: current.branches[head]?.[0] ?? `head of ${head}`,
              number,
              title,
            },
          },
        })).pipe(Effect.as(number));
      }),
    createStack: (pullRequests) =>
      Effect.flatMap(Ref.get(state), (before) => {
        if (!canStack(before, pullRequests)) {
          return rejected("POST /stacks", 422);
        }
        const number = StackNumberSchema.make(
          Math.max(7, ...EffectArray.map(before.stacks, (stack) => stack.number)) + 1,
        );
        return record(`create stack ${listed(pullRequests)}`, (current) => ({
          ...current,
          stacks: [...current.stacks, { number, unmerged: pullRequests }],
        })).pipe(Effect.as(number));
      }),
    defaultBranch: Effect.succeed("main"),
    latestChecks: (commit) => read(({ options: { checks = {} } }) => checks[commit] ?? []),
    markReadyForReview: (number) =>
      Effect.flatMap(Ref.get(state), ({ open }) =>
        Option.isSome(openNumbered(open, number))
          ? record(`publish #${number}`, (current) => ({
              ...current,
              open: updateOpen(current.open, number, (pullRequest) => ({
                ...pullRequest,
                draft: false,
              })),
            }))
          : rejected(`GET /pulls/${number}`, 404),
      ),
    mergePullRequest: (number) => record(`merge #${number}`).pipe(Effect.andThen(onMerge(number))),
    mergeStack: (number) =>
      record(`merge the stack up to #${number}`).pipe(
        Effect.andThen(onMerge(number)),
        Effect.as("merged"),
      ),
    openPullRequest: (branch) =>
      read(({ open, stacks }) =>
        Option.map(Option.fromNullishOr(open[branch]), (pullRequest) => ({
          ...pullRequest,
          stack: Option.map(stackHolding(stacks, pullRequest.number), ({ number }) => number),
        })),
      ),
    openPullRequestsFrom: (branches) =>
      read(({ open }) => EffectArray.map(branches, (branch) => Option.fromNullishOr(open[branch]))),
    pullRequestsFrom: (branch) =>
      read(({ merged, options: { pullRequestsFrom = () => [] } }) => [
        ...EffectArray.filterMap(merged, (recorded) =>
          recorded.branch === branch ? Result.succeed(recorded.pullRequest) : Result.failVoid,
        ),
        ...pullRequestsFrom(branch),
      ]),
    // GitHub answers 404 for a branch it doesn't have, which the client reads as unknown.
    requiredChecks: (branch) =>
      read(
        ({ options: { required = {} } }) =>
          required[branch] ?? {
            _tag: "Unknown" as const,
            reason: `couldn't read the rules of ${branch}: GET /branches/${branch} returned 404`,
          },
      ),
    // GitHub rejects a base change in a stack, a base that has every commit of the pull request, and
    // a base that it doesn't have. It merges a pull request with auto-merge as soon as it can. Only
    // `main` has requirements.
    setBase: (number, base) =>
      Effect.gen(function* () {
        const { branches, open, stacks } = yield* Ref.get(state);
        if (
          inAStack(stacks, [number]) ||
          lacksBranch(branches, base) ||
          Option.exists(openNumbered(open, number), (one) => containsHead(branches, base, one))
        ) {
          return yield* rejected(`PATCH /pulls/${number}`, 422);
        }
        yield* record(`base #${number} → ${base}`, (current) => ({
          ...current,
          open: updateOpen(current.open, number, (pullRequest) => ({ ...pullRequest, base })),
        }));
        if (base !== "main" && withAutoMerge(open, [number])) {
          yield* record(`GitHub merged #${number} into ${base}`, (current) => ({
            ...current,
            open: EffectRecord.filter(current.open, (pullRequest) => pullRequest.number !== number),
          }));
        }
      }),
    setDescription: (number, { body, title }) =>
      record(`describe #${number} as ${title}`, (current) => ({
        ...current,
        open: updateOpen(current.open, number, (pullRequest) => ({ ...pullRequest, body, title })),
      })),
    stackOf: (pullRequest) => read(({ stacks }) => stackHolding(stacks, pullRequest)),
    unfinishedRuns: ({ branch, commit }) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        read(({ options: { runs = {} } }) =>
          EffectArray.map(
            EffectArray.filter(
              runs[commit] ?? [],
              (run) => run.branch === branch && !run.completed && (run.listedFrom ?? 0) <= now,
            ),
            ({ id }) => WorkflowRunIdSchema.make(id),
          ),
        ),
      ),
    // GitHub turns off the stack's auto-merge.
    unstack: (number) =>
      Effect.gen(function* () {
        const { options, stacks } = yield* Ref.get(state);
        const dissolved = EffectArray.findFirst(stacks, (stack) => stack.number === number);
        if (Option.isNone(dissolved)) {
          return yield* rejected(`POST /stacks/${number}/unstack`, 404);
        }
        const { unmerged } = dissolved.value;
        const kept = EffectArray.intersection(unmerged, options.queued ?? []);
        yield* record(`unstack #${number}`, (current) => ({
          ...current,
          open: EffectRecord.map(current.open, (pullRequest) =>
            unmerged.includes(pullRequest.number)
              ? { ...pullRequest, autoMerge: Option.none() }
              : pullRequest,
          ),
          stacks: EffectArray.flatMap(current.stacks, (stack) => {
            if (stack.number !== number) {
              return [stack];
            }
            return kept.length === 0 ? [] : [{ number, unmerged: kept }];
          }),
        }));
        if (kept.length > 0) {
          return yield* GitHubFailed.make({
            message: `GitHub kept ${numbered(kept)} in stack #${number}`,
          });
        }
      }),
  };
};
