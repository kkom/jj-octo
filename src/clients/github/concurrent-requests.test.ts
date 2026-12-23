import { expect } from "bun:test";

import {
  Array as EffectArray,
  Context,
  Effect,
  Fiber,
  Layer,
  Number as EffectNumber,
  Option,
  Redacted,
  Ref,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import { itEffect } from "../../testing/it-effect";
import { GitHub, GitHubLive } from "./client";

itEffect("GitHub's client sends at most 30 requests at once", () =>
  Effect.gen(function* () {
    const unanswered = yield* Ref.make(0);
    const most = yield* Ref.make(0);
    // Answers each request a second after receiving it, with no pull requests.
    const http = HttpClient.make((request) =>
      Ref.updateAndGet(unanswered, EffectNumber.increment).pipe(
        Effect.flatMap((count) => Ref.update(most, EffectNumber.max(count))),
        Effect.andThen(Effect.sleep("1 second")),
        Effect.andThen(Ref.update(unanswered, EffectNumber.decrement)),
        Effect.as(HttpClientResponse.fromWeb(request, new Response("[]"))),
      ),
    );
    const context = yield* Layer.build(
      GitHubLive(
        { name: "name", owner: "owner" },
        { proxy: Option.none(), token: Redacted.make("test-token") },
      ).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http))),
    );
    const github = Context.get(context, GitHub);
    const reading = yield* Effect.forEach(
      EffectArray.makeBy(40, (index) => `branch-${index}`),
      github.openPullRequest,
      { concurrency: "unbounded" },
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust("2 seconds");
    const read = yield* Fiber.join(reading);
    expect({ most: yield* Ref.get(most), requests: read.length }).toStrictEqual({
      most: 30,
      requests: 40,
    });
  }),
);
