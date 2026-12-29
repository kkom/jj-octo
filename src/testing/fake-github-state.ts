import { Array as EffectArray, Effect, Option, Record as EffectRecord } from "effect";

import { GitHubFailed } from "../clients/github/failure";
import type { ListedPullRequest, PullRequestNumber, RemoteStack } from "../clients/github/types";
import type { FakeGitHubOptions } from "./fake-github";
import type { FakePullRequest } from "./pull-requests";

/** What the fake GitHub holds. */
export interface State {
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

export const withAutoMerge = (
  open: Readonly<Record<string, FakePullRequest>>,
  pullRequests: readonly PullRequestNumber[],
): boolean =>
  EffectArray.some(
    EffectRecord.values(open),
    ({ autoMerge, number }) => Option.isSome(autoMerge) && pullRequests.includes(number),
  );

export const updateOpen = (
  open: Readonly<Record<string, FakePullRequest>>,
  number: PullRequestNumber,
  update: (pullRequest: FakePullRequest) => FakePullRequest,
): Readonly<Record<string, FakePullRequest>> =>
  EffectRecord.map(open, (pullRequest) =>
    pullRequest.number === number ? update(pullRequest) : pullRequest,
  );
