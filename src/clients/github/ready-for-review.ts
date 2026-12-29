import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import { claudeCodeCloudSession } from "../../settings";
import { MarkReadyForReview } from "./documents";
import { GitHubFailed } from "./failure";
import { mutatePullRequest } from "./pull-request-mutation";
import type { Requests } from "./requests";
import { onceStackSettles } from "./stack-writes";
import type { PullRequestNumber } from "./types";

const MarkedPullRequest = Schema.Struct({
  pullRequest: Schema.NullOr(Schema.Struct({ isDraft: Schema.Boolean })),
});

const MarkedReadyForReview = Schema.Struct({
  markPullRequestReadyForReview: Schema.NullOr(MarkedPullRequest),
});

/**
 * Marks the draft ready for review through GraphQL. In a Claude Code cloud session, whose GitHub
 * proxy rejects GraphQL, it uses the proxy's own route.
 */
export const markReadyForReview = (
  requests: Requests,
  pullPath: string,
  pullRequest: PullRequestNumber,
): Effect.Effect<void, GitHubFailed> =>
  Effect.gen(function* () {
    if (yield* claudeCodeCloudSession) {
      yield* onceStackSettles(
        requests.send(HttpClientRequest.post(`${pullPath}/ccr/ready_for_review`)),
      );
      return;
    }
    const doing = `marking #${pullRequest} ready for review`;
    const data = yield* mutatePullRequest(requests, pullPath, {
      data: MarkedReadyForReview,
      document: MarkReadyForReview,
      doing,
      variables: ({ pullRequestId }) => ({ pullRequestId }),
    });
    if (data?.markPullRequestReadyForReview?.pullRequest?.isDraft !== false) {
      return yield* GitHubFailed.make({ message: `${doing} left it a draft` });
    }
  });
