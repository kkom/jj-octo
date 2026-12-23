import { expect } from "bun:test";

import { Array as EffectArray, Effect, Option, Order } from "effect";

import { callGitHub, gitHubThroughProxy, workflowRun } from "../../testing/github-client";
import { type InterceptedRequest, Reply } from "../../testing/intercepting-proxy";
import { layer } from "../../testing/it-effect";
import type { Check } from "./types";

const ACTIONS = 15_368;
const OTHER_APP = 9;

const checkRunsPath = (page: number) =>
  `/repos/owner/name/commits/abc/check-runs?filter=all&per_page=100&page=${page}`;
const workflowRunsPath = "/repos/owner/name/actions/runs?head_sha=abc&per_page=100&page=1";
const statusPath = (page: number) =>
  `/repos/owner/name/commits/abc/status?per_page=100&page=${page}`;

// A check run as GitHub lists it.
const checkRun = ({
  app = ACTIONS,
  conclusion = null,
  id,
  name,
  status = "completed",
  suite = 1,
}: {
  readonly app?: number;
  readonly conclusion?: string | null;
  readonly id: number;
  readonly name: string;
  readonly status?: string;
  readonly suite?: number;
}) => ({ app: { id: app }, check_suite: { id: suite }, conclusion, id, name, status });

// A GitHub whose listings of commit `abc` hold the check runs, statuses and workflow runs, each on
// one page.
const listing =
  (
    runs: readonly unknown[],
    statuses: readonly unknown[],
    workflowRuns: readonly unknown[] = [workflowRun({ id: 1 })],
  ) =>
  ({ path }: InterceptedRequest): unknown => {
    if (path === checkRunsPath(1)) {
      return { check_runs: runs, total_count: runs.length };
    }
    if (path === workflowRunsPath) {
      return { total_count: workflowRuns.length, workflow_runs: workflowRuns };
    }
    if (path === statusPath(1)) {
      return { state: "pending", statuses, total_count: statuses.length };
    }
    return new Reply(404, { message: "Not Found" });
  };

const REQUESTS = [
  `GET api.github.com${workflowRunsPath}`,
  `GET api.github.com${checkRunsPath(1)}`,
  `GET api.github.com${statusPath(1)}`,
];

// The checks of commit `abc`, and the requests GitHub received. They're sorted, since the check
// runs, the workflow runs and the statuses are read at once.
const readLatestChecks = (respond: (request: InterceptedRequest) => unknown) =>
  callGitHub(respond, (github) => github.latestChecks("abc")).pipe(
    Effect.map(({ requests, result }) => ({
      requests: EffectArray.sort(requests, Order.String),
      result,
    })),
  );

// A check run's result from GitHub Actions.
const check = (name: string, outcome: string, state: Check["state"]): Check => ({
  app: Option.some(ACTIONS),
  name,
  outcome,
  state,
});

layer(gitHubThroughProxy)("latestChecks", (it) => {
  it("counts only the newest run of each check", () =>
    Effect.gen(function* () {
      const checks = yield* readLatestChecks(
        listing(
          [
            // Listed newest first, as GitHub lists them, with a re-run of each check.
            checkRun({ conclusion: "success", id: 40, name: "Merge Gate" }),
            checkRun({ id: 30, name: "CI", status: "queued" }),
            checkRun({ conclusion: "success", id: 20, name: "CI" }),
            checkRun({ conclusion: "cancelled", id: 10, name: "Merge Gate" }),
            // The same name from another app is another check. Its suite has no workflow run.
            checkRun({ app: OTHER_APP, conclusion: "failure", id: 5, name: "CI", suite: 2 }),
            {
              ...checkRun({ conclusion: "success", id: 3, name: "CI" }),
              app: null,
              check_suite: null,
            },
          ],
          [],
        ),
      );
      expect(checks).toStrictEqual({
        requests: REQUESTS,
        result: [
          check("Merge Gate", "success", "passed"),
          check("CI", "queued", "pending"),
          { ...check("CI", "failure", "failed"), app: Option.some(OTHER_APP) },
          { ...check("CI", "success", "passed"), app: Option.none() },
        ],
      });
    }));

  // Two workflows can have a job of the same name. GitHub can give the older run's job the higher
  // id.
  it("counts the run of the newest check suite, whatever the runs' ids", () =>
    Effect.gen(function* () {
      const checks = yield* readLatestChecks(
        listing(
          [
            checkRun({ conclusion: "skipped", id: 50, name: "CI", suite: 7 }),
            checkRun({ conclusion: "success", id: 40, name: "CI", suite: 8 }),
          ],
          [],
          [workflowRun({ id: 8 }), workflowRun({ id: 7, workflow: 2 })],
        ),
      );
      expect(checks).toStrictEqual({
        requests: REQUESTS,
        result: [check("CI", "success", "passed")],
      });
    }));

  // A workflow can name a check after what the run is for, such as `CI (draft)`. GitHub then has no
  // result for a required `CI`, though an older run's passed.
  it("counts no check of a workflow's older run for an event, even one its newer run lacks", () =>
    Effect.gen(function* () {
      const checks = yield* readLatestChecks(
        listing(
          [
            checkRun({ conclusion: "failure", id: 30, name: "CI (draft)", suite: 8 }),
            checkRun({ conclusion: "success", id: 40, name: "CI", suite: 7 }),
            checkRun({ conclusion: "success", id: 20, name: "Push", suite: 6 }),
            checkRun({ conclusion: "success", id: 10, name: "Lint", suite: 5 }),
          ],
          [],
          [
            workflowRun({ id: 7, number: 1 }),
            workflowRun({ id: 8, number: 2 }),
            workflowRun({ event: "push", id: 6 }),
            workflowRun({ id: 5, workflow: 2 }),
          ],
        ),
      );
      expect(checks).toStrictEqual({
        requests: REQUESTS,
        result: [
          check("CI (draft)", "failure", "failed"),
          check("Push", "success", "passed"),
          check("Lint", "success", "passed"),
        ],
      });
    }));

  it("reads each conclusion as passed, failed or skipped", () =>
    Effect.gen(function* () {
      const conclusions = [
        "success",
        "neutral",
        "skipped",
        "failure",
        "cancelled",
        "timed_out",
        "action_required",
        "stale",
      ];
      const checks = yield* readLatestChecks(
        listing(
          EffectArray.map(conclusions, (conclusion, index) =>
            checkRun({ conclusion, id: index, name: conclusion }),
          ),
          [],
        ),
      );
      expect(checks).toStrictEqual({
        requests: REQUESTS,
        result: [
          check("success", "success", "passed"),
          check("neutral", "neutral", "passed"),
          check("skipped", "skipped", "skipped"),
          check("failure", "failure", "failed"),
          check("cancelled", "cancelled", "failed"),
          check("timed_out", "timed_out", "failed"),
          check("action_required", "action_required", "failed"),
          check("stale", "stale", "failed"),
        ],
      });
    }));

  it("reads each commit status, with no app", () =>
    Effect.gen(function* () {
      const checks = yield* readLatestChecks(
        listing(
          [],
          EffectArray.map(["success", "pending", "failure", "error"], (state) => ({
            context: `ci/${state}`,
            state,
          })),
        ),
      );
      expect(checks).toStrictEqual({
        requests: REQUESTS,
        result: [
          { ...check("ci/success", "success", "passed"), app: Option.none() },
          { ...check("ci/pending", "pending", "pending"), app: Option.none() },
          { ...check("ci/failure", "failure", "failed"), app: Option.none() },
          { ...check("ci/error", "error", "failed"), app: Option.none() },
        ],
      });
    }));

  it("reads every page of check runs", () =>
    Effect.gen(function* () {
      const firstPage = Array.from({ length: 100 }, (_, index) =>
        checkRun({ conclusion: "success", id: index + 2, name: `check ${index + 2}` }),
      );
      const pages: Readonly<Record<string, unknown>> = {
        [checkRunsPath(1)]: { check_runs: firstPage, total_count: 101 },
        [checkRunsPath(2)]: {
          check_runs: [checkRun({ conclusion: "failure", id: 1, name: "check 2" })],
          total_count: 101,
        },
        [statusPath(1)]: { state: "pending", statuses: [], total_count: 0 },
        [workflowRunsPath]: { total_count: 1, workflow_runs: [workflowRun({ id: 1 })] },
      };
      const { requests, result } = yield* callGitHub(
        ({ path }) => pages[path] ?? new Reply(404, { message: "Not Found" }),
        (github) => github.latestChecks("abc"),
      );
      expect({ requests: EffectArray.sort(requests, Order.String), result }).toStrictEqual({
        requests: [
          `GET api.github.com${workflowRunsPath}`,
          `GET api.github.com${checkRunsPath(1)}`,
          `GET api.github.com${checkRunsPath(2)}`,
          `GET api.github.com${statusPath(1)}`,
        ],
        result: EffectArray.map(firstPage, ({ name }) => check(name, "success", "passed")),
      });
    }));
});
