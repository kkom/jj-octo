import { describe, expect } from "bun:test";

import { Array as EffectArray, Effect, FileSystem, Path, String as EffectString } from "effect";

import { itEffect } from "../src/testing/it-effect";

const repositoryRoot = Effect.map(Path.Path, (path) => path.join(import.meta.dirname, ".."));

const NODE_MODULES_PATH = /`(?<path>node_modules\/[^`\s]+)`/gu;

const listNamedPaths = (text: string): readonly string[] =>
  EffectArray.flatMap([...EffectString.matchAll(NODE_MODULES_PATH)(text)], (match) =>
    EffectArray.fromNullishOr(match.groups?.["path"]),
  );

describe("a path under node_modules that a rule names", () => {
  itEffect("exists", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* repositoryRoot;
      const rules = path.join(root, ".claude", "rules");
      const entries = yield* fs.readDirectory(rules);
      const files = EffectArray.filter(entries, EffectString.endsWith(".md"));
      const perFile = yield* Effect.forEach(
        files,
        (file) =>
          Effect.map(fs.readFileString(path.join(rules, file)), (text) =>
            EffectArray.map(listNamedPaths(text), (named) => ({ file, named })),
          ),
        { concurrency: "unbounded" },
      );
      const named = perFile.flat();
      const missing = yield* Effect.filter(
        named,
        (rule) => Effect.map(fs.exists(path.join(root, rule.named)), (exists) => !exists),
        { concurrency: "unbounded" },
      );
      expect({ found: named.length > 0, missing }).toStrictEqual({
        found: true,
        missing: [],
      });
    }),
  );
});
