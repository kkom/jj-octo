import { Effect, Option, Ref } from "effect";

import type { AutoMergeRequests } from "../clients/github/auto-merge";
import { claudeCodeCloudSession } from "../settings";
import { inAStack, openNumbered, rejected, type State, updateOpen } from "./fake-github-state";

/** The fake GitHub's auto-merge. `record` records a call and changes what the fake holds. */
export const fakeAutoMergeRequests = (
  state: Ref.Ref<State>,
  record: (call: string, update: (current: State) => State) => Effect.Effect<void>,
): AutoMergeRequests => ({
  autoMergeOf: (number) =>
    Effect.map(Ref.get(state), ({ open }) =>
      Option.flatMap(openNumbered(open, number), ({ autoMerge }) => autoMerge),
    ),
  disableAutoMerge: (number) =>
    record(`auto-merge off for #${number}`, (current) => ({
      ...current,
      open: updateOpen(current.open, number, (pullRequest) => ({
        ...pullRequest,
        autoMerge: Option.none(),
      })),
    })),
  // GitHub rejects it outside a stack for a pull request that can merge now, as into a branch
  // without merge requirements. In a stack, it also needs what the GitHub proxy of a Claude Code
  // cloud session doesn't send.
  enableAutoMerge: (number, method) =>
    Effect.gen(function* () {
      const cloudSession = yield* claudeCodeCloudSession;
      const { open, stacks } = yield* Ref.get(state);
      const inStack = inAStack(stacks, [number]);
      const onMain = Option.exists(openNumbered(open, number), ({ base }) => base === "main");
      if (inStack ? cloudSession : !onMain) {
        return yield* rejected(`turning auto-merge on for #${number}`, 422);
      }
      yield* record(
        `auto-merge on for #${number}${inStack ? " and those below" : ""} by ${method}`,
        (current) => ({
          ...current,
          open: updateOpen(current.open, number, (pullRequest) => ({
            ...pullRequest,
            autoMerge: Option.some(method),
          })),
        }),
      );
    }),
});
