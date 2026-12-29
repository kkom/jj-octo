import { Array as EffectArray, Option } from "effect";

import {
  type ListedPullRequest,
  type PullRequest,
  type PullRequestNumber,
  PullRequestNumberSchema,
  type PullRequestState,
  type RemoteStack,
  StackNumberSchema,
} from "../clients/github/types";

export const pullRequests = (...numbers: readonly number[]): readonly PullRequestNumber[] =>
  EffectArray.map(numbers, (number) => PullRequestNumberSchema.make(number));

/** A stack with the unmerged pull requests given. */
export const stackNumbered = (number: number, ...unmerged: readonly number[]): RemoteStack => ({
  number: StackNumberSchema.make(number),
  unmerged: pullRequests(...unmerged),
});

/** Stack #7 alone, with the unmerged pull requests given. */
export const stackOf = (...unmerged: readonly number[]): readonly RemoteStack[] => [
  stackNumbered(7, ...unmerged),
];

/** A pull request that the fake GitHub holds, which takes its stack from the stacks it holds. */
export type FakePullRequest = Omit<PullRequest, "stack">;

/** An open draft pull request with no body, and with auto-merge off. */
export const openPullRequest = (base: string, number: number, title: string): FakePullRequest => ({
  autoMerge: Option.none(),
  base,
  body: "",
  draft: true,
  head: `head-${number}`,
  number: PullRequestNumberSchema.make(number),
  title,
});

/** #1 for `a` against `main`, and #2 for `b` against `a`. */
export const openPullRequestsAB: Readonly<Record<"a" | "b", FakePullRequest>> = {
  a: openPullRequest("main", 1, "a"),
  b: openPullRequest("a", 2, "b"),
};

/** `openPullRequestsAB`, and #3 for `c` against `b`. */
export const openPullRequestsABC: Readonly<Record<"a" | "b" | "c", FakePullRequest>> = {
  ...openPullRequestsAB,
  c: openPullRequest("b", 3, "c"),
};

/** Pull request `number` of this repository, as a listing shows it. */
export const pullRequest = (
  number: number,
  state: PullRequestState,
  head: string,
): ListedPullRequest => ({
  createdAt: "2026-01-01T00:00:00Z",
  head,
  number: PullRequestNumberSchema.make(number),
  stack: Option.none(),
  state,
  title: `Pull request ${number}`,
  url: `https://github.com/kkom/jj-octo/pull/${number}`,
});
