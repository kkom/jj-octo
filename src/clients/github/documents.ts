import { graphql } from "./graphql";

// The GraphQL documents jj-octo sends, typed by GraphQL Code Generator (`codegen.ts`).

// Only GitHub's GraphQL API can turn auto-merge on or off, or make a draft ready for review.

export const DisableAutoMerge = graphql(`
  mutation DisableAutoMerge($pullRequestId: ID!, $includeStack: Boolean!) {
    disablePullRequestAutoMerge(
      input: { pullRequestId: $pullRequestId, includeStack: $includeStack }
    ) {
      pullRequest {
        number
      }
    }
  }
`);

export const EnableAutoMerge = graphql(`
  mutation EnableAutoMerge(
    $pullRequestId: ID!
    $mergeMethod: PullRequestMergeMethod!
    $includeStack: Boolean!
  ) {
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
`);

export const MarkReadyForReview = graphql(`
  mutation MarkReadyForReview($pullRequestId: ID!) {
    markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId }) {
      pullRequest {
        isDraft
      }
    }
  }
`);
