import { Effect, Option } from "effect";
import { TestConsole } from "effect/testing";

import { type FakeGitHub, gitHubCalls } from "./fake-github";
import type { FakePullRequest } from "./pull-requests";

/** The pull request, ready for review and with auto-merge on. */
export const autoMerging = (pullRequest: FakePullRequest): FakePullRequest => ({
  ...pullRequest,
  autoMerge: Option.some("squash"),
  draft: false,
});

/** The fake GitHub's `calls`, and what was printed to stderr. */
export const callsAndPrinted: Effect.Effect<
  { readonly calls: readonly string[]; readonly printed: readonly unknown[] },
  never,
  FakeGitHub
> = Effect.gen(function* () {
  return { calls: yield* gitHubCalls, printed: yield* TestConsole.errorLines };
});
