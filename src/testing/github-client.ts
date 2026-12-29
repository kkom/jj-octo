import {
  Array as EffectArray,
  Effect,
  type FileSystem,
  Layer,
  type Path,
  Option,
  Redacted,
  Result,
  Schema,
  String as EffectString,
} from "effect";
import { FetchHttpClient } from "effect/http";
import type { ChildProcessSpawner } from "effect/process";

import { GitHub, GitHubLive } from "../clients/github/client";
import type { WorkflowRuns } from "../clients/github/responses";
import {
  type InterceptedRequest,
  InterceptingProxy,
  interceptingProxy,
} from "./intercepting-proxy";

/** The real client for `owner/name`, sending its requests through a proxy for `api.github.com`. */
export const gitHubThroughProxy: Layer.Layer<
  GitHub | InterceptingProxy,
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> = Layer.unwrap(
  Effect.map(InterceptingProxy, ({ ca, url }) =>
    GitHubLive(
      { name: "name", owner: "owner" },
      { proxy: Option.some({ ca: Option.some(ca), url }), token: Redacted.make("test-token") },
    ),
  ),
).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(interceptingProxy("api.github.com")),
);

/**
 * Answers GitHub's requests with `respond`, and runs `use` with the client. Returns its result and
 * the requests, without the CONNECTs.
 */
export const callGitHub = <A, E>(
  respond: (request: InterceptedRequest) => unknown,
  use: (github: GitHub["Service"]) => Effect.Effect<A, E>,
): Effect.Effect<
  { readonly requests: readonly string[]; readonly result: A },
  E,
  GitHub | InterceptingProxy
> =>
  Effect.gen(function* () {
    const proxy = yield* InterceptingProxy;
    yield* proxy.answer(respond);
    const result = yield* GitHub.use(use);
    const log = yield* proxy.log;
    return {
      requests: EffectArray.filter(log, (line) => !EffectString.startsWith("CONNECT ")(line)),
      result,
    };
  });

const decodeJson = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Unknown));

/** The JSON bodies of the requests GitHub received at the path, or at every path. */
export const bodiesSent = (
  path?: string,
): Effect.Effect<readonly unknown[], never, InterceptingProxy> =>
  InterceptingProxy.use(({ requests }) => requests).pipe(
    Effect.map((requests) =>
      EffectArray.map(
        EffectArray.filter(requests, (request) => path === undefined || request.path === path),
        ({ body }) => Result.getOrThrow(decodeJson(body)),
      ),
    ),
  );

/** A workflow run as GitHub lists it, whose check suite has the run's id. */
export const workflowRun = ({
  event = "pull_request",
  id,
  number = id,
  status = "completed",
  workflow = 1,
}: {
  readonly event?: string;
  readonly id: number;
  readonly number?: number;
  readonly status?: string;
  readonly workflow?: number;
}): (typeof WorkflowRuns.Type)["workflow_runs"][number] => ({
  check_suite_id: id,
  event,
  id,
  run_number: number,
  status,
  workflow_id: workflow,
});

// The path of a page of the search for open, approved pull requests with the terms.
export const searchPath = (terms: string, page = 1): string =>
  `/search/issues?${new URLSearchParams([
    ["order", "asc"],
    ["q", `repo:owner/name is:pr is:open review:approved ${terms}`],
    ["sort", "created"],
    ["per_page", "100"],
    ["page", String(page)],
  ]).toString()}`;
