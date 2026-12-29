import { Effect, type Schema } from "effect";
import { type HttpClientRequest, HttpClientResponse } from "effect/http";

import { GitHubFailed, urlOf } from "./failure";

/** Both fail on an error status, and `json` also decodes the body. */
export interface Requests {
  readonly json: <S extends Schema.Top>(
    schema: S,
  ) => (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<S["Type"], GitHubFailed, S["DecodingServices"]>;
  readonly send: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, GitHubFailed>;
}

/** Decodes the body of the response to the request. */
export const decodeBody = <S extends Schema.Top>(
  schema: S,
  request: HttpClientRequest.HttpClientRequest,
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<S["Type"], GitHubFailed, S["DecodingServices"]> =>
  HttpClientResponse.schemaBodyJson(schema)(response).pipe(
    Effect.catchTags({
      HttpClientError: (error) => Effect.fail(GitHubFailed.make({ message: error.message })),
      SchemaError: (error) =>
        Effect.fail(
          GitHubFailed.make({
            message: `unexpected response to ${urlOf(request)}: ${error.message}`,
          }),
        ),
    }),
  );
