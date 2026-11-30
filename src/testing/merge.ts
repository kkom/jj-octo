import type { Effect } from "effect";

import { merge, type MergeFailed } from "../cli/gh/merge";
import type { GitHub } from "../clients/github/client";
import type { RepositoryClients } from "./scratch-process";

/** Merges up to the revision without cancelling runs. */
export const merging = (
  revision: string,
): Effect.Effect<void, MergeFailed, GitHub | RepositoryClients> =>
  merge(revision, { cancelPrRuns: false });
