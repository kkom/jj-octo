import { Array as EffectArray, Effect, Layer, Record as EffectRecord } from "effect";

import { lines } from "../cli/gh/stack/changes";
import type { GitHub } from "../clients/github/client";
import { Jj } from "../clients/jj";
import { FakeGitHub, fakeGitHub, setUpGitHub } from "./fake-github";
import type { FixtureServices } from "./it-effect";
import { openPullRequest, stackOf } from "./pull-requests";
import type { RepositoryClients } from "./scratch-process";
import { pushedStack, ScratchRepository } from "./scratch-repository";

const receivePush = Effect.gen(function* () {
  const github = yield* FakeGitHub;
  const repository = yield* ScratchRepository;
  const heads = yield* repository.branches;
  const branches = yield* Effect.all(
    EffectRecord.map(heads, (_, branch) =>
      Effect.map(repository.git("rev-list", `main..${branch}`), lines),
    ),
    { concurrency: "unbounded" },
  );
  yield* github.receivePush(branches);
});

// Jj, whose pushes the fake GitHub receives.
const pushingJj = Layer.effect(
  Jj,
  Effect.gen(function* () {
    const jj = yield* Jj;
    const context = yield* Effect.context<FakeGitHub | ScratchRepository>();
    return {
      ...jj,
      run: (args) =>
        jj
          .run(args)
          .pipe(
            Effect.tap(() =>
              args[0] === "git" && args[1] === "push"
                ? Effect.provideContext(receivePush, context)
                : Effect.void,
            ),
          ),
    };
  }),
);

/**
 * `pushedStack`, and a fake GitHub that receives the pushes to it. Each change has an open draft
 * pull request, numbered from 1 at the bottom, and stack #7 holds them.
 */
export const pushedPullRequests = (
  ...names: readonly string[]
): Layer.Layer<
  FakeGitHub | GitHub | RepositoryClients | ScratchRepository,
  never,
  FixtureServices
> =>
  pushingJj.pipe(
    Layer.provideMerge(
      Layer.effectDiscard(
        Effect.gen(function* () {
          const repository = yield* ScratchRepository;
          const heads = yield* repository.branches;
          yield* setUpGitHub({
            open: EffectRecord.fromEntries(
              EffectArray.map(names, (name, index) => [
                name,
                {
                  ...openPullRequest(names[index - 1] ?? "main", index + 1, name),
                  head: heads[name] ?? "",
                },
              ]),
            ),
            stacks: stackOf(...EffectArray.map(names, (_, index) => index + 1)),
          });
          yield* receivePush;
        }),
      ),
    ),
    Layer.provideMerge(Layer.merge(pushedStack(...names), fakeGitHub)),
  );
