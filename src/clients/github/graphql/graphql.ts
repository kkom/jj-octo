/* eslint-disable */
import type { DocumentTypeDecoration } from '@graphql-typed-document-node/core';
/** Internal type. DO NOT USE DIRECTLY. */
type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
/** Internal type. DO NOT USE DIRECTLY. */
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
/** Represents available types of methods to use when merging a pull request. */
export type PullRequestMergeMethod =
  /** Add all commits from the head branch to the base branch with a merge commit. */
  | 'MERGE'
  /** Add all commits from the head branch onto the base branch individually. */
  | 'REBASE'
  /** Combine all commits from the head branch into a single commit in the base branch. */
  | 'SQUASH';

export type DisableAutoMergeMutationVariables = Exact<{
  pullRequestId: string | number;
  includeStack: boolean;
}>;


export type DisableAutoMergeMutation = { disablePullRequestAutoMerge: { pullRequest: { number: number } | null } | null };

export type EnableAutoMergeMutationVariables = Exact<{
  pullRequestId: string | number;
  mergeMethod: PullRequestMergeMethod;
  includeStack: boolean;
}>;


export type EnableAutoMergeMutation = { enablePullRequestAutoMerge: { pullRequest: { number: number } | null } | null };

export type MarkReadyForReviewMutationVariables = Exact<{
  pullRequestId: string | number;
}>;


export type MarkReadyForReviewMutation = { markPullRequestReadyForReview: { pullRequest: { isDraft: boolean } | null } | null };

export class TypedDocumentString<TResult, TVariables>
  extends String
  implements DocumentTypeDecoration<TResult, TVariables>
{
  __apiType?: NonNullable<DocumentTypeDecoration<TResult, TVariables>['__apiType']>;
  private value: string;
  public __meta__?: Record<string, any> | undefined;

  constructor(value: string, __meta__?: Record<string, any> | undefined) {
    super(value);
    this.value = value;
    this.__meta__ = __meta__;
  }

  override toString(): string & DocumentTypeDecoration<TResult, TVariables> {
    return this.value;
  }
}

export const DisableAutoMergeDocument = new TypedDocumentString(`
    mutation DisableAutoMerge($pullRequestId: ID!, $includeStack: Boolean!) {
  disablePullRequestAutoMerge(
    input: { pullRequestId: $pullRequestId, includeStack: $includeStack }
  ) {
    pullRequest {
      number
    }
  }
}
    `) as unknown as TypedDocumentString<DisableAutoMergeMutation, DisableAutoMergeMutationVariables>;
export const EnableAutoMergeDocument = new TypedDocumentString(`
    mutation EnableAutoMerge($pullRequestId: ID!, $mergeMethod: PullRequestMergeMethod!, $includeStack: Boolean!) {
  enablePullRequestAutoMerge(
    input: {
      pullRequestId: $pullRequestId
      mergeMethod: $mergeMethod
      includeStack: $includeStack
    }
  ) {
    pullRequest {
      number
    }
  }
}
    `) as unknown as TypedDocumentString<EnableAutoMergeMutation, EnableAutoMergeMutationVariables>;
export const MarkReadyForReviewDocument = new TypedDocumentString(`
    mutation MarkReadyForReview($pullRequestId: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId }) {
    pullRequest {
      isDraft
    }
  }
}
    `) as unknown as TypedDocumentString<MarkReadyForReviewMutation, MarkReadyForReviewMutationVariables>;