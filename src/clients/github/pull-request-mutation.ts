import { Array as EffectArray, Effect, Predicate, type Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import { GitHubFailed } from "./failure";
import type { TypedDocumentString } from "./graphql/graphql";
import type { Requests } from "./requests";
import { type GraphqlDataSchema, graphqlResponseOf, PullRequestToChange } from "./responses";
import { onceStackSettles } from "./stack-writes";

/**
 * Runs a GraphQL mutation on the pull request at `pullPath`, and returns its data, read with the
 * schema `data`. `doing` says what the mutation does, for the message of a failure.
 */
export const mutatePullRequest = <Data, Variables, S extends Schema.Top>(
  { json }: Requests,
  pullPath: string,
  {
    data: dataSchema,
    document,
    doing,
    variables,
  }: {
    readonly data: GraphqlDataSchema<Data, S>;
    readonly document: TypedDocumentString<Data, Variables>;
    readonly doing: string;
    readonly variables: (pullRequest: {
      readonly inStack: boolean;
      readonly pullRequestId: string;
    }) => NoInfer<Variables>;
  },
): Effect.Effect<S["Type"] | null | undefined, GitHubFailed, S["DecodingServices"]> =>
  Effect.gen(function* () {
    const { node_id, stack } = yield* json(PullRequestToChange)(HttpClientRequest.get(pullPath));
    const request = HttpClientRequest.post("/graphql").pipe(
      HttpClientRequest.bodyJsonUnsafe({
        query: document.toString(),
        variables: variables({
          inStack: Predicate.isNotNullish(stack),
          pullRequestId: node_id,
        }),
      }),
    );
    return yield* json(graphqlResponseOf<Data>()(dataSchema))(request).pipe(
      // GitHub sends GraphQL errors with a 200.
      Effect.flatMap(({ data, errors = [] }) =>
        errors.length === 0
          ? Effect.succeed(data)
          : GitHubFailed.make({
              message: `${doing} failed: ${EffectArray.join(
                EffectArray.map(errors, ({ message }) => message),
                "; ",
              )}`,
            }),
      ),
      onceStackSettles,
    );
  });
