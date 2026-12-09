import type { BackendImpact } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import {
  buildProgram,
  linkBackendHunks,
  type BackendLinkOracle,
  type LinkableScreen,
} from "./backendLinks.ts";
import {
  CODE_FILE,
  isTestFile,
  parseModule,
  parseTsconfigAliases,
  type ModuleInfo,
} from "./backendModules.ts";
import type { ChangeBlock } from "./visualDiffCore.ts";

const TREE_LIMIT = 16 * 1024 * 1024;
const SOURCE_BUDGET = 48 * 1024 * 1024;
const MAX_FILE_BYTES = 1024 * 1024;

/** Runs git in the workspace and returns stdout, or null when the command fails. */
export type GitRun = (
  args: ReadonlyArray<string>,
  maxOutputBytes: number,
  stdin?: string,
) => Effect.Effect<string | null>;

/** Parses `git cat-file --batch` output, in request order; a missing object yields null. */
const parseCatFileBatch = (output: string): ReadonlyArray<string | null> => {
  const bytes = new TextEncoder().encode(output);
  const decoder = new TextDecoder();
  const out: Array<string | null> = [];
  let at = 0;
  while (at < bytes.length) {
    const newline = bytes.indexOf(10, at);
    if (newline < 0) break;
    const header = decoder.decode(bytes.subarray(at, newline));
    at = newline + 1;
    const size = /^[0-9a-f]+ blob (\d+)$/.exec(header)?.[1];
    if (size === undefined) {
      out.push(null);
      continue;
    }
    const end = at + Number(size);
    if (end > bytes.length) break;
    out.push(decoder.decode(bytes.subarray(at, end)));
    at = end + 1;
  }
  return out;
};

const batch = Effect.fn("VisualDiffService.catFileBatch")(function* (
  run: GitRun,
  specs: ReadonlyArray<string>,
  budget: number,
) {
  if (specs.length === 0) return [];
  const out = yield* run(["cat-file", "--batch"], budget, `${specs.join("\n")}\n`);
  return parseCatFileBatch(out ?? "");
});

/** Reads every code module at the head commit, then links each logic hunk to the screens it reaches. */
export const linkBackendFromGit = Effect.fn("VisualDiffService.linkBackend")(function* (input: {
  readonly base: string;
  readonly head: string;
  readonly blocks: ReadonlyArray<ChangeBlock>;
  readonly screens: ReadonlyArray<LinkableScreen>;
  readonly run: GitRun;
  readonly oracle?: BackendLinkOracle;
}): Effect.fn.Return<ReadonlyArray<BackendImpact>> {
  const oracle = input.oracle === undefined ? {} : { oracle: input.oracle };
  const needsCode = input.blocks.some(
    (block) => block.kind === "logic" && CODE_FILE.test(block.file) && !isTestFile(block.file),
  );
  if (!needsCode) {
    return linkBackendHunks({
      blocks: input.blocks,
      program: {
        modules: new Map(),
        sources: new Map(),
        importers: new Map(),
        callers: new Map(),
        patterns: new Map(),
        hubs: new Set(),
      },
      baseModules: new Map(),
      screens: input.screens,
      ...oracle,
    });
  }
  const tree = yield* input.run(["ls-tree", "-r", "-l", "-z", input.head], TREE_LIMIT);
  const files: string[] = [];
  const code: string[] = [];
  let budget = 0;
  for (const record of (tree ?? "").split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const file = record.slice(tab + 1);
    files.push(file);
    const size = Number(record.slice(0, tab).trim().split(/\s+/).at(-1));
    if (!CODE_FILE.test(file) || isTestFile(file) || !(size <= MAX_FILE_BYTES)) continue;
    if (budget + size > SOURCE_BUDGET) continue;
    budget += size;
    code.push(file);
  }
  const contents = yield* batch(
    input.run,
    [...code, "tsconfig.json", "jsconfig.json"].map((file) => `${input.head}:${file}`),
    budget + 1024 * 1024,
  );
  const sources = new Map<string, string>();
  code.forEach((file, index) => {
    const text = contents[index];
    if (typeof text === "string") sources.set(file, text);
  });
  const tsconfig = contents[code.length] ?? contents[code.length + 1] ?? null;
  const program = buildProgram({ sources, files, aliases: parseTsconfigAliases(tsconfig) });

  const deletions = [
    ...new Set(
      input.blocks
        .filter((block) => block.kind === "logic" && block.head === null && sources.has(block.file))
        .map((block) => block.baseFile),
    ),
  ];
  const baseTexts = yield* batch(
    input.run,
    deletions.map((file) => `${input.base}:${file}`),
    SOURCE_BUDGET,
  );
  const baseModules = new Map<string, ModuleInfo>();
  deletions.forEach((file, index) => {
    const text = baseTexts[index];
    if (typeof text === "string") baseModules.set(file, parseModule(text));
  });
  return linkBackendHunks({
    blocks: input.blocks,
    program,
    baseModules,
    screens: input.screens,
    ...oracle,
  });
});
