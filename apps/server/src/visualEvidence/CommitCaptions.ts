import { GitObjectSha, VisualDiffError, type HunkId, type VisualCaption } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type { ChangeBlock } from "./visualDiffCore.ts";

const MAX_COMMITS = 300;
const MAX_BLAMED_FILES = 40;
const MAX_CAPTIONS_PER_HUNK = 5;
const MAX_TEXT = 2000;
const GIT_OUTPUT_LIMIT = 16 * 1024 * 1024;

const RECORD = "\u001e";
const FIELD = "\u001f";

const LOG_FORMAT = `--format=${RECORD}%H${FIELD}%s${FIELD}%(trailers:key=UI,valueonly,unfold)${FIELD}%(trailers:key=UI-Why,valueonly,unfold)${FIELD}%(trailers:key=UI-Surface,valueonly,unfold)`;

const clean = (value: string | undefined): string | null => {
  const first = value
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");
  return first === undefined ? null : first.slice(0, MAX_TEXT);
};

/** Commits in `base..head`, oldest first, with their `UI`, `UI-Why` and `UI-Surface` trailers. */
const parseCommitLog = (stdout: string): ReadonlyArray<VisualCaption> =>
  stdout
    .split(RECORD)
    .filter((record) => record.trim() !== "")
    .flatMap((record) => {
      const [commit, subject, ui, why, surface] = record.trim().split(FIELD);
      if (commit === undefined || !/^[0-9a-f]{40,64}$/.test(commit)) return [];
      return [
        {
          commit: GitObjectSha.make(commit),
          subject: (subject ?? "").slice(0, MAX_TEXT),
          ui: clean(ui),
          why: clean(why),
          surface: clean(surface),
        },
      ];
    });

/** Final line number to the commit that last wrote it inside the range; boundary lines are left out. */
const parseBlame = (stdout: string): ReadonlyMap<number, string> => {
  const lines = new Map<number, string>();
  let current: { sha: string; line: number; boundary: boolean } | null = null;
  for (const text of stdout.split("\n")) {
    const header = /^([0-9a-f]{40,64}) \d+ (\d+)(?: \d+)?$/.exec(text);
    if (header !== null) {
      current = { sha: header[1] as string, line: Number(header[2]), boundary: false };
    } else if (current !== null && text === "boundary") {
      current.boundary = true;
    } else if (current !== null && text.startsWith("\t")) {
      if (!current.boundary) lines.set(current.line, current.sha);
      current = null;
    }
  }
  return lines;
};

export class CommitCaptions extends Context.Service<
  CommitCaptions,
  {
    /** The commits in `base..head` that wrote each block's lines, as captions in commit order. */
    readonly forBlocks: (input: {
      readonly cwd: string;
      readonly base: GitObjectSha;
      readonly head: GitObjectSha;
      readonly blocks: ReadonlyArray<ChangeBlock>;
    }) => Effect.Effect<ReadonlyMap<HunkId, ReadonlyArray<VisualCaption>>, VisualDiffError>;
  }
>()("t3/visualEvidence/CommitCaptions") {}

/** @public */
export const make = Effect.gen(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;

  const run = Effect.fn("CommitCaptions.git")(function* (
    cwd: string,
    operation: string,
    args: ReadonlyArray<string>,
    options?: { readonly tolerateFailure?: boolean },
  ) {
    return yield* git
      .execute({
        operation,
        cwd,
        args,
        maxOutputBytes: GIT_OUTPUT_LIMIT,
        timeoutMs: 30_000,
        allowNonZeroExit: options?.tolerateFailure === true,
      })
      .pipe(Effect.mapError((cause) => new VisualDiffError({ reason: "git-failed", cwd, cause })));
  });

  const forBlocks = Effect.fn("CommitCaptions.forBlocks")(function* (input: {
    readonly cwd: string;
    readonly base: GitObjectSha;
    readonly head: GitObjectSha;
    readonly blocks: ReadonlyArray<ChangeBlock>;
  }) {
    const result = new Map<HunkId, ReadonlyArray<VisualCaption>>();
    if (input.blocks.length === 0) return result;
    const range = `${input.base}..${input.head}`;
    const log = yield* run(input.cwd, "CommitCaptions.log", [
      "log",
      "--no-merges",
      "--reverse",
      `--max-count=${MAX_COMMITS}`,
      LOG_FORMAT,
      range,
    ]);
    const commits = parseCommitLog(log.stdout);
    if (commits.length === 0) return result;
    const order = new Map(commits.map((caption, index) => [caption.commit as string, index]));
    const byCommit = new Map(commits.map((caption) => [caption.commit as string, caption]));

    const blameCache = new Map<string, ReadonlyMap<number, string>>();
    const fileCommitCache = new Map<string, ReadonlySet<string>>();
    const blame = Effect.fn("CommitCaptions.blame")(function* (file: string) {
      const cached = blameCache.get(file);
      if (cached !== undefined) return cached;
      const parsed =
        blameCache.size >= MAX_BLAMED_FILES
          ? new Map<number, string>()
          : parseBlame(
              (yield* run(
                input.cwd,
                "CommitCaptions.blame",
                ["blame", "--line-porcelain", range, "--", file],
                { tolerateFailure: true },
              )).stdout,
            );
      blameCache.set(file, parsed);
      return parsed;
    });
    const fileCommits = Effect.fn("CommitCaptions.fileCommits")(function* (file: string) {
      const cached = fileCommitCache.get(file);
      if (cached !== undefined) return cached;
      const out = yield* run(
        input.cwd,
        "CommitCaptions.fileLog",
        ["log", "--no-merges", "--format=%H", range, "--", file],
        { tolerateFailure: true },
      );
      const shas = new Set(out.stdout.split("\n").filter((line) => byCommit.has(line)));
      fileCommitCache.set(file, shas);
      return shas;
    });

    for (const block of input.blocks) {
      const shas = new Set<string>();
      if (block.head !== null) {
        const lines = yield* blame(block.file);
        for (let line = block.head.start; line <= block.head.end; line++) {
          const sha = lines.get(line);
          if (sha !== undefined && byCommit.has(sha)) shas.add(sha);
        }
      }
      if (shas.size === 0) {
        for (const sha of yield* fileCommits(block.head === null ? block.baseFile : block.file)) {
          shas.add(sha);
        }
      }
      const captions = [...shas]
        .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
        .slice(0, MAX_CAPTIONS_PER_HUNK)
        .flatMap((sha) => {
          const caption = byCommit.get(sha);
          return caption === undefined ? [] : [caption];
        });
      if (captions.length > 0) result.set(block.hunkId, captions);
    }
    return result;
  });

  return CommitCaptions.of({ forBlocks });
});

export const layer = Layer.effect(CommitCaptions, make);
