import { Array as EffectArray, Effect, Option, Record as EffectRecord } from "effect";

import { GitHubFailed } from "../clients/github/failure";
import type { ListedPullRequest, PullRequestNumber, RemoteStack } from "../clients/github/types";
import type { FakeGitHubOptions } from "./fake-github";
import type { FakePullRequest } from "./pull-requests";

/** The commits of each branch that the trunk lacks, newest first, by branch name. */
export type PushedBranches = Readonly<Record<string, readonly string[]>>;

/** What the fake GitHub holds. */
export interface State {
  /** The branches that `receivePush` received. */
  readonly branches: PushedBranches;
  readonly calls: readonly string[];
  /** How many pull requests the fake opened. */
  readonly created: number;
  /** The pull requests `recordMerge` recorded, newest first, with the branch of each. */
  readonly merged: readonly { readonly branch: string; readonly pullRequest: ListedPullRequest }[];
  readonly open: Readonly<Record<string, FakePullRequest>>;
  readonly options: FakeGitHubOptions;
  readonly stacks: readonly RemoteStack[];
}

/** GitHub's error response to the request. */
export const rejected = (request: string, status: number): Effect.Effect<never, GitHubFailed> =>
  Effect.fail(GitHubFailed.make({ message: `${request} returned ${status}`, status }));

export const inAStack = (
  stacks: readonly RemoteStack[],
  pullRequests: readonly PullRequestNumber[],
): boolean =>
  EffectArray.some(stacks, ({ unmerged }) =>
    EffectArray.some(unmerged, (pr) => pullRequests.includes(pr)),
  );

export const stackHolding = (
  stacks: readonly RemoteStack[],
  pullRequest: PullRequestNumber,
): Option.Option<RemoteStack> =>
  EffectArray.findFirst(stacks, ({ unmerged }) => unmerged.includes(pullRequest));

export const openNumbered = (
  open: Readonly<Record<string, FakePullRequest>>,
  number: PullRequestNumber,
): Option.Option<FakePullRequest> =>
  EffectArray.findFirst(EffectRecord.values(open), (pullRequest) => pullRequest.number === number);

/** Whether GitHub lacks the branch. Without a push received, the fake can't tell, and says no. */
export const lacksBranch = (branches: PushedBranches, branch: string): boolean =>
  !EffectRecord.isEmptyReadonlyRecord(branches) && branches[branch] === undefined;

/** Whether the base has every commit of the pull request. */
export const containsHead = (
  branches: PushedBranches,
  base: string,
  { head }: Pick<FakePullRequest, "head">,
): boolean => branches[base]?.includes(head) ?? false;

export const withAutoMerge = (
  open: Readonly<Record<string, FakePullRequest>>,
  pullRequests: readonly PullRequestNumber[],
): boolean =>
  EffectArray.some(
    EffectRecord.values(open),
    ({ autoMerge, number }) => Option.isSome(autoMerge) && pullRequests.includes(number),
  );

/**
 * Whether GitHub takes the pull requests, bottom to top, into a stack above `below`: none is in a
 * stack or has auto-merge on, and each is based on the branch of the one before it.
 */
export const canStack = (
  { open, stacks }: Pick<State, "open" | "stacks">,
  pullRequests: readonly PullRequestNumber[],
  below: readonly PullRequestNumber[] = [],
): boolean => {
  const chain = EffectArray.map([...below.slice(-1), ...pullRequests], (number) =>
    EffectRecord.findFirst(open, (one) => one.number === number),
  );
  return (
    !inAStack(stacks, pullRequests) &&
    !withAutoMerge(open, pullRequests) &&
    EffectArray.every(EffectArray.zip(chain, chain.slice(1)), ([lower, upper]) =>
      Option.exists(lower, ([branch]) => Option.exists(upper, ([, { base }]) => base === branch)),
    )
  );
};

export const updateOpen = (
  open: Readonly<Record<string, FakePullRequest>>,
  number: PullRequestNumber,
  update: (pullRequest: FakePullRequest) => FakePullRequest,
): Readonly<Record<string, FakePullRequest>> =>
  EffectRecord.map(open, (pullRequest) =>
    pullRequest.number === number ? update(pullRequest) : pullRequest,
  );
