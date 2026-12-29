import { Array as EffectArray, Option, Schema } from "effect";

import { responseOf } from "./openapi";
import {
  type ListedPullRequest,
  MergeMethodSchema,
  PullRequestNumberSchema,
  type RemoteStack,
  StackNumberSchema,
} from "./types";

// The fields read from each GitHub response the client decodes.

export const CreatedPullRequest = responseOf<"pulls/create">()(
  Schema.Struct({ number: PullRequestNumberSchema }),
);
export const CreatedStack = responseOf<"pull-request-stacks/create">()(
  Schema.Struct({ number: StackNumberSchema }),
);
const StackOfPullRequest = Schema.Struct({ number: Schema.optionalKey(StackNumberSchema) });
const AutoMerge = Schema.NullOr(Schema.Struct({ merge_method: MergeMethodSchema }));
export const PullRequests = responseOf<"pulls/list">()(
  Schema.Array(
    Schema.Struct({
      auto_merge: AutoMerge,
      base: Schema.Struct({ ref: Schema.String }),
      body: Schema.NullOr(Schema.String),
      draft: Schema.optionalKey(Schema.Boolean),
      head: Schema.Struct({ sha: Schema.String }),
      number: PullRequestNumberSchema,
      stack: Schema.optionalKey(Schema.NullOr(StackOfPullRequest)),
      title: Schema.String,
    }),
  ),
);
export const AnyPullRequests = responseOf<"pulls/list">()(
  Schema.Array(
    Schema.Struct({
      created_at: Schema.String,
      draft: Schema.optionalKey(Schema.Boolean),
      head: Schema.Struct({ sha: Schema.String }),
      html_url: Schema.String,
      merged_at: Schema.NullOr(Schema.String),
      number: PullRequestNumberSchema,
      stack: Schema.optionalKey(Schema.NullOr(StackOfPullRequest)),
      state: Schema.String,
      title: Schema.String,
    }),
  ),
);
export const StackPullRequests = responseOf<"pull-request-stacks/get">()(
  Schema.Struct({
    pull_requests: Schema.Array(
      Schema.Struct({
        base: Schema.Struct({ ref: Schema.String }),
        draft: Schema.Boolean,
        head: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
        number: PullRequestNumberSchema,
        state: Schema.String,
      }),
    ),
  }),
);
const StackedPullRequest = Schema.Struct({
  merged_at: Schema.NullOr(Schema.String),
  number: PullRequestNumberSchema,
});
export const Stacks = responseOf<"pull-request-stacks/list">()(
  Schema.Array(
    Schema.Struct({ number: StackNumberSchema, pull_requests: Schema.Array(StackedPullRequest) }),
  ),
);
/** What GitHub kept of a stack that it dissolved. */
export const KeptStack = responseOf<"pull-request-stacks/unstack">()(
  Schema.Struct({
    pull_requests: Schema.Array(
      Schema.Struct({ number: PullRequestNumberSchema, state: Schema.String }),
    ),
  }),
);
export const PullRequestAutoMerge = responseOf<"pulls/get">()(
  Schema.Struct({ auto_merge: AutoMerge, state: Schema.String }),
);
/** What a GraphQL mutation of a pull request needs. */
export const PullRequestToChange = responseOf<"pulls/get">()(
  Schema.Struct({
    node_id: Schema.String,
    stack: Schema.optionalKey(Schema.NullOr(StackOfPullRequest)),
  }),
);
export const FoundPullRequests = responseOf<"search/issues-and-pull-requests">()(
  Schema.Struct({
    incomplete_results: Schema.Boolean,
    items: Schema.Array(Schema.Struct({ number: PullRequestNumberSchema })),
    total_count: Schema.Finite,
  }),
);
export const RepositoryDetails = responseOf<"repos/get">()(
  Schema.Struct({ default_branch: Schema.String }),
);
const MergeRequest = Schema.Struct({
  details: Schema.Struct({
    message: Schema.String,
    uuid: Schema.optionalKey(Schema.String),
  }),
  status: Schema.Literals(["enqueued", "failed", "merged", "pending"]),
});
export const StartedMerge = responseOf<"pulls/merge-async">()(MergeRequest);
export const MergeResult = responseOf<"pulls/get-merge-async-result">()(MergeRequest);
// GitHub types an int64 id as `number | bigint`, though JSON parses only to a number.
const Int64 = Schema.Union([Schema.Finite, Schema.BigInt]);
const WorkflowRun = Schema.Struct({
  check_suite_id: Schema.optionalKey(Int64),
  event: Schema.String,
  id: Int64,
  run_number: Schema.Finite,
  status: Schema.NullOr(Schema.String),
  workflow_id: Schema.Finite,
});
export const WorkflowRuns = responseOf<"actions/list-workflow-runs-for-repo">()(
  Schema.Struct({ workflow_runs: Schema.Array(WorkflowRun) }),
);

const CheckRun = Schema.Struct({
  app: Schema.NullOr(Schema.Struct({ id: Schema.Finite })),
  check_suite: Schema.NullOr(Schema.Struct({ id: Int64 })),
  conclusion: Schema.NullOr(Schema.String),
  id: Int64,
  name: Schema.String,
  status: Schema.String,
});
export const CheckRuns = responseOf<"checks/list-for-ref">()(
  Schema.Struct({ check_runs: Schema.Array(CheckRun) }),
);
const CommitStatus = Schema.Struct({ context: Schema.String, state: Schema.String });
export const CombinedStatus = responseOf<"repos/get-combined-status-for-ref">()(
  Schema.Struct({ statuses: Schema.Array(CommitStatus) }),
);
// A status check rule that `StatusCheckRule` can't decode also fails `OtherRule`, so the response
// fails rather than the rule going unread.
const StatusCheck = Schema.Struct({
  context: Schema.String,
  integration_id: Schema.optionalKey(Schema.Finite),
});
export const StatusCheckRule = Schema.Struct({
  parameters: Schema.optionalKey(
    Schema.Struct({ required_status_checks: Schema.Array(StatusCheck) }),
  ),
  type: Schema.Literal("required_status_checks"),
});
const { literal: STATUS_CHECKS } = StatusCheckRule.fields.type;
const OtherRule = Schema.Struct({
  type: Schema.String.pipe(
    Schema.check(
      Schema.makeFilter((type) => type !== STATUS_CHECKS || `a type other than ${STATUS_CHECKS}`),
    ),
  ),
});
export const BranchRules = responseOf<"repos/get-branch-rules">()(
  Schema.Array(Schema.Union([StatusCheckRule, OtherRule])),
);
const ProtectionCheck = Schema.Struct({
  app_id: Schema.NullOr(Schema.Finite),
  context: Schema.String,
});
const RequiredStatusChecks = Schema.Struct({
  checks: Schema.Array(ProtectionCheck),
  enforcement_level: Schema.optionalKey(Schema.String),
});
export const BranchProtection = responseOf<"repos/get-branch">()(
  Schema.Struct({
    protected: Schema.Boolean,
    protection: Schema.optionalKey(
      Schema.Struct({ required_status_checks: Schema.optionalKey(RequiredStatusChecks) }),
    ),
  }),
);

const GraphqlErrors = Schema.Array(Schema.Struct({ message: Schema.String }));

type GraphqlResponse<S extends Schema.Top> = Schema.Struct<{
  readonly data: Schema.optionalKey<Schema.NullOr<S>>;
  readonly errors: Schema.optionalKey<typeof GraphqlErrors>;
}>;

export type GraphqlDataSchema<Data, S extends Schema.Top> = S &
  ([Data] extends [S["Encoded"]] ? unknown : { readonly mismatch: "the generated type" });

/**
 * A GraphQL response's schema, from the fields read from `data`. GitHub sends `errors` with or
 * instead of `data`. It compiles only if `Data`, the document's generated type, decodes with it.
 */
export const graphqlResponseOf =
  <Data>() =>
  <S extends Schema.Top>(data: GraphqlDataSchema<Data, S>): GraphqlResponse<S> =>
    Schema.Struct({
      data: Schema.optionalKey(Schema.NullOr(data)),
      errors: Schema.optionalKey(GraphqlErrors),
    });

export const listedPullRequest = ({
  created_at,
  draft,
  head,
  html_url,
  merged_at,
  number,
  stack,
  state,
  title,
}: (typeof AnyPullRequests.Type)[number]): ListedPullRequest => {
  const open = draft === true ? "draft" : "ready";
  const closed = merged_at === null ? "closed" : "merged";
  return {
    createdAt: created_at,
    head: head.sha,
    number,
    // The stack's page sits beside the pull request's: `…/pull/2` and `…/stack/7`.
    stack: Option.map(Option.fromNullishOr(stack?.number), (stackNumber) => ({
      number: stackNumber,
      url: new URL(`../stack/${stackNumber}`, html_url).href,
    })),
    state: state === "open" ? open : closed,
    title,
    url: html_url,
  };
};

export const remoteStack = ({
  number,
  pull_requests,
}: (typeof Stacks.Type)[number]): RemoteStack => ({
  number,
  unmerged: EffectArray.map(
    EffectArray.filter(pull_requests, ({ merged_at }) => merged_at === null),
    (pullRequest) => pullRequest.number,
  ),
});
