import { expect } from "bun:test";

import { Array as EffectArray, Effect, Option, Order } from "effect";

import { callGitHub, gitHubThroughProxy } from "../../testing/github-client";
import { type InterceptedRequest, Reply } from "../../testing/intercepting-proxy";
import { layer } from "../../testing/it-effect";
import {
  type MergeMethod,
  type OpenPullRequest,
  PullRequestNumberSchema,
  StackNumberSchema,
} from "./types";

const branchPath = (branch: string) => `/repos/owner/name/pulls?head=owner%3A${branch}&state=open`;
const STACK_PATH = "/repos/owner/name/stacks/7";

// Pull request `number` from `branch`, as GitHub lists it, and as the client returns it.
const fromBranch = (
  branch: string,
  number: number,
  {
    draft = true,
    state = "open",
  }: { readonly draft?: boolean; readonly state?: "closed" | "open" } = {},
) => ({
  github: {
    auto_merge: null,
    base: { ref: `base of ${branch}` },
    body: null,
    draft,
    head: { ref: branch, sha: `head-${number}` },
    number,
    state,
    title: `Pull request ${number}`,
  },
  read: {
    base: `base of ${branch}`,
    draft,
    head: `head-${number}`,
    number: PullRequestNumberSchema.make(number),
  } satisfies OpenPullRequest,
});

const a = fromBranch("a", 1);
const b = fromBranch("b", 2, { draft: false });
const c = fromBranch("c", 3);

// The pull requests that `responses`, by path, give for the branches. The requests are sorted,
// since some are sent at once.
const readFrom = (branches: readonly string[], responses: Readonly<Record<string, unknown>>) =>
  callGitHub(
    ({ path }: InterceptedRequest) => responses[path] ?? new Reply(404, { message: "Not Found" }),
    (github) => github.openPullRequestsFrom(branches),
  ).pipe(
    Effect.map(({ requests, result }) => ({
      requests: EffectArray.sort(requests, Order.String),
      result,
    })),
  );

const get = (path: string) => `GET api.github.com${path}`;

layer(gitHubThroughProxy)("openPullRequestsFrom", (it) => {
  it("reads the other branches' pull requests from the first one's stack", () =>
    Effect.gen(function* () {
      const read = yield* readFrom(["a", "b", "c"], {
        [branchPath("a")]: [{ ...a.github, stack: { number: 7 } }],
        [STACK_PATH]: { pull_requests: [a.github, b.github, c.github] },
      });
      expect(read).toStrictEqual({
        requests: [get(branchPath("a")), get(STACK_PATH)],
        result: [Option.some(a.read), Option.some(b.read), Option.some(c.read)],
      });
    }));

  // `b`'s pull request in the stack merged, and a new one is open. The stack goes on above `c`.
  it("reads a branch with no open pull request in the stack on its own", () =>
    Effect.gen(function* () {
      const reopened = fromBranch("b", 5);
      const read = yield* readFrom(["a", "b", "c"], {
        [branchPath("a")]: [{ ...a.github, stack: { number: 7 } }],
        [branchPath("b")]: [reopened.github],
        [branchPath("c")]: [],
        [STACK_PATH]: {
          pull_requests: [
            a.github,
            fromBranch("b", 2, { state: "closed" }).github,
            fromBranch("d", 4).github,
          ],
        },
      });
      expect(read).toStrictEqual({
        requests: [
          get(branchPath("a")),
          get(branchPath("b")),
          get(branchPath("c")),
          get(STACK_PATH),
        ],
        result: [Option.some(a.read), Option.some(reopened.read), Option.none()],
      });
    }));

  it("reads each branch on its own where the first has no stack", () =>
    Effect.gen(function* () {
      const read = yield* readFrom(["a", "b"], {
        [branchPath("a")]: [{ ...a.github, stack: null }],
        [branchPath("b")]: [b.github],
      });
      expect(read).toStrictEqual({
        requests: [get(branchPath("a")), get(branchPath("b"))],
        result: [Option.some(a.read), Option.some(b.read)],
      });
    }));

  it("reads no stack for one branch", () =>
    Effect.gen(function* () {
      const read = yield* readFrom(["a"], {
        [branchPath("a")]: [{ ...a.github, stack: { number: 7 } }],
      });
      expect(read).toStrictEqual({
        requests: [get(branchPath("a"))],
        result: [Option.some(a.read)],
      });
    }));
});

layer(gitHubThroughProxy)("openPullRequest", (it) => {
  it.each([
    {
      has: "auto-merge",
      listed: {
        auto_merge: {
          commit_message: null,
          commit_title: null,
          enabled_by: { login: "kkom" },
          merge_method: "squash",
        },
        stack: null,
      },
      read: { autoMerge: Option.some<MergeMethod>("squash"), stack: Option.none() },
    },
    {
      has: "a stack",
      listed: { auto_merge: null, stack: { number: 7 } },
      read: { autoMerge: Option.none(), stack: Option.some(StackNumberSchema.make(7)) },
    },
  ])("reads a pull request with $has", ({ listed, read }) =>
    Effect.gen(function* () {
      const outcome = yield* callGitHub(
        () => [{ ...a.github, ...listed }],
        (github) => github.openPullRequest("a"),
      );
      expect(outcome).toStrictEqual({
        requests: [get(branchPath("a"))],
        result: Option.some({ ...a.read, ...read, body: "", title: "Pull request 1" }),
      });
    }),
  );
});
