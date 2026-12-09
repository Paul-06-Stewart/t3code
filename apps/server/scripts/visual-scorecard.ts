// @effect-diagnostics nodeBuiltinImport:off - Plain Node CLI that reads corpus plans and spawns one child per PR.
// @effect-diagnostics globalConsole:off globalFetch:off processEnv:off
// @effect-diagnostics effectFnOpportunity:off - Static stub for the workspace allowlist.
/**
 * Visual diff corpus scorecard (SYNTHESIS.md section 6).
 *
 * Parent:  node scripts/visual-scorecard.ts --out <dir> [--only <pr,...>]
 * Child:   node scripts/visual-scorecard.ts --one '<row json>'   (one process per PR, so RSS is per diff)
 *
 * Inputs: VD_NOTES, VD_TERMINAL_REPO, VD_CRM_REPO and VD_TERMINAL_RUNS.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { GitObjectSha, type StepDiff, type VisualDiffResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../src/config.ts";
import * as EvidenceStore from "../src/visualEvidence/EvidenceStore.ts";
import * as VisualDiffService from "../src/visualEvidence/VisualDiffService.ts";
import {
  buildStepElementIndex,
  cssClassTokens,
  cssTokenKey,
  explainUnlinked,
  linkBlocksInStep,
  parseCssRules,
  parsePatch,
  type StepElementIndex,
} from "../src/visualEvidence/visualDiffCore.ts";
import * as GitVcsDriver from "../src/vcs/GitVcsDriver.ts";
import * as VcsProcess from "../src/vcs/VcsProcess.ts";
import * as KnownWorkspaces from "../src/workspace/KnownWorkspaces.ts";

const requiredEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};
const NOTES = requiredEnv("VD_NOTES");
const CORPUS_TERMINAL = requiredEnv("VD_TERMINAL_REPO");
const CORPUS_CRM = requiredEnv("VD_CRM_REPO");
const TERMINAL_RUNS = requiredEnv("VD_TERMINAL_RUNS");
const TERMINAL_NAME = NodePath.basename(CORPUS_TERMINAL);

const COLUMNS = [
  "repo",
  "pr",
  "base",
  "head",
  "files",
  "+/-",
  "base_cache_hit",
  "capture_s (base, head)",
  "capture_peak_rss_mb",
  "diff_warm_s",
  "reviewer_rss_mb",
  "journeys_run",
  "journeys_affected",
  "steps_changed",
  "hunks_total",
  "jsx_mapped/total",
  "css_mapped/total",
  "logic_total",
  "unmapped_by_reason",
  "false_positive_links (control+comment)",
  "regions",
  "unexplained_regions",
  "captions_present",
  "noise_pct (same-SHA)",
  "incomparable",
  "verdict_fail_steps",
  "notes",
  "diff_cold_s",
  "control_hunks",
  "control_links",
  "comment_hunks",
  "unmapped_without_reason",
  "steps_added_removed",
  "journeys_both_sides",
  "hunks_truncated",
] as const;

type Column = (typeof COLUMNS)[number];
type Row = Record<Column, string>;

interface PlanRow {
  readonly repo: string;
  readonly pr: string;
  readonly cwd: string;
  readonly base: string;
  readonly head: string;
  readonly baseCacheHit: boolean;
  readonly captureS: string;
  readonly capturePeakRssMb: string;
  readonly noisePct: string;
  readonly notes: string;
}

const git = (cwd: string, args: ReadonlyArray<string>, max = 64 * 1024 * 1024): string =>
  NodeChildProcess.execFileSync("git", [...args], { cwd, encoding: "utf8", maxBuffer: max });

const readTsv = (file: string) => {
  const lines = NodeFS.readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"));
  const header = (lines[0] ?? "").split("\t");
  return lines.slice(1).map((line) => {
    const cells = line.split("\t");
    return Object.fromEntries(header.map((name, index) => [name, cells[index] ?? ""])) as Record<
      string,
      string
    >;
  });
};

const pixelHashes = (bundleFile: string): Map<string, string> => {
  const map = new Map<string, string>();
  const bundle = JSON.parse(NodeFS.readFileSync(bundleFile, "utf8")) as {
    journeys: Array<{ journeyId: string; steps: Array<{ stepId: string; pixelHash: string }> }>;
  };
  for (const journey of bundle.journeys)
    for (const step of journey.steps)
      map.set(`${journey.journeyId}/${step.stepId}`, step.pixelHash);
  return map;
};

/** Same-SHA noise: percent of steps whose pixelHash differs between two captures; null when not repeated. */
const noiseFor = (sha8: string): { pct: number; differing: number; total: number } | null => {
  const a = NodePath.join(TERMINAL_RUNS, "out", `${sha8}.run1.bundle.json`);
  const b = NodePath.join(TERMINAL_RUNS, "out", `${sha8}.run2.bundle.json`);
  if (!NodeFS.existsSync(a) || !NodeFS.existsSync(b)) return null;
  const first = pixelHashes(a);
  const second = pixelHashes(b);
  let differing = 0;
  for (const [key, hash] of first) if (second.get(key) !== hash) differing++;
  return { pct: (differing / first.size) * 100, differing, total: first.size };
};

const buildPlan = (): ReadonlyArray<PlanRow> => {
  const plan = JSON.parse(
    NodeFS.readFileSync(NodePath.join(TERMINAL_RUNS, "plan.json"), "utf8"),
  ) as {
    rows: Array<{ pr: number; base: string; head: string; title: string }>;
  };
  const tsv = readTsv(NodePath.join(NOTES, "corpus", "terminal-capture.tsv"));
  const run1 = new Map(tsv.filter((row) => row.run === "1").map((row) => [row.sha, row]));
  const heads = new Set(plan.rows.map((row) => row.head.slice(0, 8)));
  const rows: PlanRow[] = [];
  for (const row of plan.rows.toSorted((a, b) => a.pr - b.pr)) {
    const baseKey = row.base.slice(0, 8);
    const headKey = row.head.slice(0, 8);
    const baseRun = run1.get(baseKey);
    const headRun = run1.get(headKey);
    const noise = noiseFor(headKey);
    const peak = Math.max(Number(baseRun?.peak_rss_mb ?? 0), Number(headRun?.peak_rss_mb ?? 0));
    rows.push({
      repo: TERMINAL_NAME,
      pr: `#${row.pr}`,
      cwd: CORPUS_TERMINAL,
      base: row.base,
      head: row.head,
      baseCacheHit: heads.has(baseKey),
      captureS: `${baseRun?.wall_s || "n/a"},${headRun?.wall_s || "n/a"}`,
      capturePeakRssMb: peak > 0 ? String(peak) : "",
      noisePct: noise === null ? "" : `${noise.pct.toFixed(1)} (${noise.differing}/${noise.total})`,
      notes: row.title,
    });
  }
  const crm = JSON.parse(
    NodeFS.readFileSync(NodePath.join(NOTES, "corpus", "crm-capture.json"), "utf8"),
  ) as Array<{
    pr: string;
    base: string;
    head: string;
    captureS: string;
    capturePeakRssMb: string;
    notes: string;
  }>;
  for (const row of crm) {
    rows.push({
      repo: "crm",
      pr: row.pr,
      cwd: CORPUS_CRM,
      base: row.base,
      head: row.head,
      baseCacheHit: false,
      captureS: row.captureS,
      capturePeakRssMb: row.capturePeakRssMb,
      noisePct: "",
      notes: row.notes,
    });
  }
  return rows;
};

const layer = VisualDiffService.layer.pipe(
  Layer.provideMerge(
    Layer.succeed(
      KnownWorkspaces.KnownWorkspaces,
      KnownWorkspaces.KnownWorkspaces.of({
        contains: () => Effect.succeed(true),
        assertContains: () => Effect.void,
      }),
    ),
  ),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-visual-scorecard-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const CONTROL_JSX_FILE = "src/__vd_control__/UnrenderedControl.tsx";
const CONTROL_CSS_FILE = "src/__vd_control__/unrendered-control.module.css";
const CONTROL_CSS_SOURCE = ".vdControlOnlyClass {\n  color: red;\n}\n";

const controlPatch = (commentTarget: { file: string; line: number } | null): string => {
  const parts = [
    [
      `diff --git a/${CONTROL_JSX_FILE} b/${CONTROL_JSX_FILE}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${CONTROL_JSX_FILE}`,
      "@@ -0,0 +1,1 @@",
      '+export const UnrenderedControl = () => <div className="vdControlOnlyClass">control</div>;',
    ],
    [
      `diff --git a/${CONTROL_CSS_FILE} b/${CONTROL_CSS_FILE}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${CONTROL_CSS_FILE}`,
      "@@ -0,0 +1,3 @@",
      ...CONTROL_CSS_SOURCE.trimEnd()
        .split("\n")
        .map((line) => `+${line}`),
    ],
  ];
  if (commentTarget !== null) {
    parts.push([
      `diff --git a/${commentTarget.file} b/${commentTarget.file}`,
      `--- a/${commentTarget.file}`,
      `+++ b/${commentTarget.file}`,
      `@@ -${commentTarget.line},0 +${commentTarget.line},1 @@`,
      "+// seeded comment-only control",
    ]);
  }
  return `${parts.map((lines) => lines.join("\n")).join("\n")}\n`;
};

interface ScoredResult {
  readonly row: Row;
}

const empty = (): Row => Object.fromEntries(COLUMNS.map((name) => [name, ""])) as Row;

const runOne = Effect.fn("VisualScorecard.runOne")(function* (plan: PlanRow) {
  const service = yield* VisualDiffService.VisualDiffService;
  const store = yield* EvidenceStore.EvidenceStore;
  const row = empty();
  row.repo = plan.repo;
  row.pr = plan.pr;
  row.base = plan.base.slice(0, 8);
  row.head = plan.head.slice(0, 8);
  row.base_cache_hit = String(plan.baseCacheHit);
  row["capture_s (base, head)"] = plan.captureS;
  row.capture_peak_rss_mb = plan.capturePeakRssMb;
  row["noise_pct (same-SHA)"] = plan.noisePct;
  row.notes = plan.notes;

  const numstat = git(plan.cwd, ["diff", "--numstat", plan.base, plan.head])
    .trim()
    .split("\n")
    .filter((l) => l !== "");
  let added = 0;
  let removed = 0;
  for (const line of numstat) {
    const [a, d] = line.split("\t");
    added += Number(a) || 0;
    removed += Number(d) || 0;
  }
  row.files = String(numstat.length);
  row["+/-"] = `+${added}/-${removed}`;

  const input = {
    cwd: plan.cwd,
    base: GitObjectSha.make(plan.base),
    head: GitObjectSha.make(plan.head),
  };
  const t0 = performance.now();
  const cold = yield* service.get(input);
  const coldS = (performance.now() - t0) / 1000;
  if (cold._tag === "MissingBundles") {
    row.notes = `MissingBundles base=${cold.base} head=${cold.head}; ${plan.notes}`;
    return { row } satisfies ScoredResult;
  }
  const t1 = performance.now();
  yield* service.get(input);
  const warmS = (performance.now() - t1) / 1000;
  row.diff_cold_s = coldS.toFixed(2);
  row.diff_warm_s = warmS.toFixed(3);
  const result: VisualDiffResult = cold.result;

  const steps: StepDiff[] = result.journeys.flatMap((journey) => journey.steps);
  const changed = steps.filter(
    (step): step is Extract<StepDiff, { _tag: "Changed" }> => step._tag === "Changed",
  );
  const regions = changed.flatMap((step) => step.regions);
  const linked = new Set(result.links.map((link) => link.hunkId));
  const kindOf = new Map(result.hunks.map((hunk) => [hunk.hunkId, hunk.kind]));
  const ratio = (kind: string) => {
    const total = result.hunks.filter((hunk) => hunk.kind === kind).length;
    const mapped = result.hunks.filter(
      (hunk) => hunk.kind === kind && linked.has(hunk.hunkId),
    ).length;
    return `${mapped}/${total}`;
  };
  const reasons = new Map<string, number>();
  for (const entry of result.unlinkedHunks)
    reasons.set(entry.reason, (reasons.get(entry.reason) ?? 0) + 1);
  const reasonIds = new Set(result.unlinkedHunks.map((entry) => entry.hunkId));
  const unmappedWithoutReason = result.hunks.filter(
    (hunk) => !linked.has(hunk.hunkId) && !reasonIds.has(hunk.hunkId),
  ).length;
  const commentLinks = result.links.filter((link) => {
    const kind = kindOf.get(link.hunkId);
    return kind === "comment" || kind === "import";
  }).length;

  row.journeys_run = String(result.journeys.length);
  row.journeys_affected = String(result.journeys.filter((journey) => journey.affected).length);
  row.steps_changed = String(changed.length);
  row.hunks_total = String(result.hunks.length);
  row["jsx_mapped/total"] = ratio("jsx");
  row["css_mapped/total"] = ratio("css");
  row.logic_total = String(result.hunks.filter((hunk) => hunk.kind === "logic").length);
  row.unmapped_by_reason = [...reasons.entries()]
    .map(([reason, count]) => `${reason}:${count}`)
    .join(";");
  row.unmapped_without_reason = String(unmappedWithoutReason);
  row.regions = String(regions.length);
  row.unexplained_regions = String(regions.filter((region) => region.hunkIds.length === 0).length);
  row.captions_present = String(regions.filter((region) => region.captions.length > 0).length);
  row.incomparable = String(steps.filter((step) => step._tag === "Incomparable").length);
  row.steps_added_removed = String(
    steps.filter((step) => step._tag === "Added" || step._tag === "Removed").length,
  );
  row.journeys_both_sides = String(
    result.journeys.filter((journey) =>
      journey.steps.some((step) => step._tag !== "Added" && step._tag !== "Removed"),
    ).length,
  );
  row.hunks_truncated = String(result.hunks.length >= 4000);
  row.comment_hunks = String(
    result.hunks.filter((hunk) => hunk.kind === "comment" || hunk.kind === "import").length,
  );

  const handle = yield* store.open(plan.cwd);
  const headStored = yield* handle.readBundle(input.head);
  const baseStored = yield* handle.readBundle(input.base);
  if (Option.isNone(headStored) || Option.isNone(baseStored)) return { row } satisfies ScoredResult;
  row.verdict_fail_steps = String(
    headStored.value.bundle.journeys
      .filter((journey) => journey.verdict !== "pass")
      .reduce((sum, journey) => sum + journey.steps.length, 0),
  );

  const indexes: Array<{
    side: "base" | "head";
    journeyId: (typeof headStored.value.bundle.journeys)[number]["journeyId"];
    stepId: (typeof headStored.value.bundle.journeys)[number]["steps"][number]["stepId"];
    index: StepElementIndex;
  }> = [];
  for (const [side, stored] of [
    ["base", baseStored.value],
    ["head", headStored.value],
  ] as const) {
    for (const journey of stored.bundle.journeys) {
      for (const step of journey.steps) {
        const elements = yield* handle
          .readElements(step.elements)
          .pipe(Effect.orElseSucceed(() => []));
        indexes.push({
          side,
          journeyId: journey.journeyId,
          stepId: step.stepId,
          index: buildStepElementIndex(elements),
        });
      }
    }
  }
  const renderedFiles = new Set<string>();
  for (const entry of indexes)
    for (const file of entry.index.spansByFile.keys()) renderedFiles.add(file);

  let commentTarget: { file: string; line: number } | null = null;
  let widest = -1;
  for (const entry of indexes) {
    if (entry.side !== "head") continue;
    for (const [file, spans] of entry.index.spansByFile) {
      for (const span of spans) {
        if (span.endLine - span.startLine > widest) {
          widest = span.endLine - span.startLine;
          commentTarget = { file, line: span.startLine };
        }
      }
    }
  }

  const realPatch = git(plan.cwd, [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--find-renames",
    "-U0",
    plan.base,
    plan.head,
  ]);
  const seeded = parsePatch(`${realPatch}${controlPatch(commentTarget)}`);
  const realCount = parsePatch(realPatch).length;
  const controlBlocks = seeded.slice(realCount);
  const controlIds = new Set(controlBlocks.map((block) => block.hunkId));
  const cssBlock = controlBlocks.find((block) => block.file === CONTROL_CSS_FILE);
  const cssTokens = new Map<string, ReadonlyArray<string>>();
  if (cssBlock?.head) {
    cssTokens.set(
      cssTokenKey(cssBlock.hunkId, "head"),
      cssClassTokens(parseCssRules(CONTROL_CSS_SOURCE), cssBlock.head),
    );
  }
  const controlLinks = [];
  for (const entry of indexes) {
    controlLinks.push(
      ...linkBlocksInStep({
        blocks: controlBlocks,
        side: entry.side,
        index: entry.index,
        locator: { journeyId: entry.journeyId, stepId: entry.stepId },
        cssTokens,
      }),
    );
  }
  const seededUnlinked = explainUnlinked(seeded, controlLinks, renderedFiles).filter((entry) =>
    controlIds.has(entry.hunkId),
  );
  const falseLinks = controlLinks.filter((link) => controlIds.has(link.hunkId)).length;
  row.control_hunks = String(controlBlocks.length);
  row.control_links = String(falseLinks);
  row["false_positive_links (control+comment)"] = String(falseLinks + commentLinks);
  const controlSummary = seededUnlinked.map((entry) => entry.reason).join("|");
  row.notes = `${plan.notes} [controls unlinked: ${controlSummary || "none"}; comment control ${commentTarget === null ? "skipped (no rendered file)" : `${commentTarget.file}:${commentTarget.line}`}]`;
  return { row } satisfies ScoredResult;
});

const csvCell = (value: string) =>
  /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

const runChild = async (plan: PlanRow) => {
  const { row } = await Effect.runPromise(runOne(plan).pipe(Effect.provide(layer)));
  row.reviewer_rss_mb = String(Math.round(process.resourceUsage().maxRSS / 1024));
  process.stdout.write(`\nVDROW ${JSON.stringify(row)}\n`);
};

const num = (value: string) => (value === "" ? 0 : Number(value));

const writeSummary = (rows: ReadonlyArray<Row>, outDir: string) => {
  const scored = rows.filter((row) => row.diff_warm_s !== "");
  const unscored = rows.filter((row) => row.diff_warm_s === "");
  const sum = (name: Column) => scored.reduce((total, row) => total + num(row[name]), 0);
  const max = (name: Column) => Math.max(0, ...scored.map((row) => num(row[name])));
  const fp = sum("false_positive_links (control+comment)");
  const controls = sum("control_hunks");
  const commentHunks = sum("comment_hunks");
  const warmMax = max("diff_warm_s");
  const rssMax = max("reviewer_rss_mb");
  const rssOver = scored.filter((row) => num(row.reviewer_rss_mb) >= 500).length;
  const noReason = sum("unmapped_without_reason");
  const noiseShas = [...new Set(rows.map((row) => row.head))]
    .map((sha) => ({ sha, noise: noiseFor(sha) }))
    .filter((entry) => entry.noise !== null);
  const baseNoise = [...new Set(rows.map((row) => row.base))]
    .filter((sha) => !noiseShas.some((entry) => entry.sha === sha))
    .map((sha) => ({ sha, noise: noiseFor(sha) }))
    .filter((entry) => entry.noise !== null);
  const allNoise = [...noiseShas, ...baseNoise];
  const noisy = allNoise.filter((entry) => (entry.noise?.differing ?? 0) > 0);
  const verdict = (ok: boolean) => (ok ? "VERIFIED" : "NOT VERIFIED");
  const reasons = new Map<string, number>();
  for (const row of scored)
    for (const part of row.unmapped_by_reason.split(";").filter((p) => p !== "")) {
      const [reason, count] = part.split(":");
      reasons.set(reason ?? "", (reasons.get(reason ?? "") ?? 0) + Number(count));
    }
  const totalUnmapped = [...reasons.values()].reduce((a, b) => a + b, 0);
  const hunks = sum("hunks_total");
  const ratioSum = (name: "jsx_mapped/total" | "css_mapped/total") =>
    scored.reduce(
      (acc, row) => {
        const [m, t] = row[name].split("/").map(Number);
        return { m: acc.m + (m ?? 0), t: acc.t + (t ?? 0) };
      },
      { m: 0, t: 0 },
    );
  const jsx = ratioSum("jsx_mapped/total");
  const css = ratioSum("css_mapped/total");
  const lines = [
    "# Visual diff scorecard",
    "",
    `Rows: ${rows.length} (${scored.length} scored, ${unscored.length} not scored). Source: corpus bundles in each repo's .git/t3-visual, diffed by VisualDiffService (cold then warm call) in one child process per PR. Columns follow SYNTHESIS.md section 6; extra columns appended at the end of scorecard.csv.`,
    "",
    "## Pass bars",
    "",
    "| Bar | Result | Verdict |",
    "| --- | --- | --- |",
    `| 0 false-positive links on controls and comment-only hunks | ${fp} links across ${controls} seeded control hunks (unrendered jsx, unrendered css module, comment inside the widest rendered span) and ${commentHunks} real comment/import hunks, ${scored.length} PRs | ${verdict(fp === 0)} |`,
    `| Same-SHA noise 0% | measured on ${allNoise.length} SHAs: ${allNoise.map((e) => `${e.sha} ${e.noise?.differing}/${e.noise?.total}`).join(", ")}; ${noisy.length} not zero. The other SHAs have one capture and were not measured | ${verdict(allNoise.length > 0 && noisy.length === 0)} |`,
    `| Warm diff under 3 s | max ${warmMax.toFixed(3)} s over ${scored.length} PRs (cold max ${max("diff_cold_s").toFixed(2)} s) | ${verdict(warmMax < 3)} |`,
    `| Reviewer RSS under 500 MB | max ${rssMax} MB; ${rssOver} of ${scored.length} PRs at or over 500 MB. Peak RSS of the child process after a cold and a warm get(); a process that only reports MissingBundles peaks near 242 MB | ${verdict(rssMax < 500)} |`,
    `| Every unmapped hunk has a reason | ${noReason} unmapped hunks without a reason, of ${totalUnmapped} unmapped | ${verdict(noReason === 0)} |`,
    "",
    "Mapped rate (reported, not gated): " +
      `jsx ${jsx.m}/${jsx.t} (${jsx.t === 0 ? "n/a" : ((100 * jsx.m) / jsx.t).toFixed(1)}%), css ${css.m}/${css.t} (${css.t === 0 ? "n/a" : ((100 * css.m) / css.t).toFixed(1)}%), logic hunks ${sum("logic_total")} (never linked), total hunks ${hunks}.`,
    "",
    "## Top misses by reason",
    "",
    "| Reason | Hunks | Share of unmapped |",
    "| --- | --- | --- |",
    ...[...reasons.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(
        ([reason, count]) =>
          `| ${reason} | ${count} | ${((100 * count) / Math.max(1, totalUnmapped)).toFixed(1)}% |`,
      ),
    "",
    "## Rows not scored",
    "",
    ...unscored.map((row) => `- ${row.repo} ${row.pr} (${row.base}..${row.head}): ${row.notes}`),
    "",
    "## Caveats",
    "",
    "- Base and head were captured with different route sets for most pairs (each SHA used the resolver over the union of changed files of the PRs that use it), so many journeys are Added or Removed rather than compared. `steps_added_removed` and `journeys_both_sides` show how many steps were comparable; `journeys_affected` counts Added and Removed journeys.",
    `- Consecutive PRs in ${TERMINAL_NAME} mirror each other (for example #273/#274, #280/#281) and give near-identical rows.`,
    "- Controls are seeded after the real diff in the same patch: an unrendered tsx file, an unrendered css module with a class nothing uses, and a one-line comment inserted inside the widest rendered source span of the head bundle. They run through linkBlocksInStep over every step of both bundles, not through the service result.",
    "- crm 088e0a12..450653bb is 697 commits, not a PR; hunks are capped at 4000 by the parser (`hunks_truncated`).",
    "- Reviewer RSS counts the whole scorecard child (node, Effect layers, bundle decode, PNG decode), so it is an upper bound on the server's incremental cost.",
    `- Same-SHA noise differing steps are prototype_team and prototype_banners at 390 wide (from the capture stream).`,
    "",
    "## Rows",
    "",
    "See scorecard.csv.",
    "",
  ];
  NodeFS.writeFileSync(NodePath.join(outDir, "scorecard.md"), lines.join("\n"));
};

const flag = (name: string) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};

const main = () => {
  const one = flag("--one");
  if (one !== undefined) {
    void runChild(JSON.parse(one) as PlanRow).then(
      () => process.exit(0),
      (error) => {
        process.stderr.write(`${String(error)}\n`);
        process.exit(1);
      },
    );
    return;
  }
  const outDir = flag("--out") ?? NodePath.join(NOTES, "corpus");
  const only = flag("--only")?.split(",");
  NodeFS.mkdirSync(outDir, { recursive: true });
  const rows: Row[] = [];
  for (const plan of buildPlan()) {
    if (only !== undefined && !only.includes(plan.pr)) continue;
    const child = NodeChildProcess.spawnSync(
      process.execPath,
      [process.argv[1] ?? "", "--one", JSON.stringify(plan)],
      {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        timeout: 15 * 60_000,
      },
    );
    const line = child.stdout.split("\n").find((l) => l.startsWith("VDROW "));
    if (line === undefined) {
      const row = empty();
      row.repo = plan.repo;
      row.pr = plan.pr;
      row.base = plan.base.slice(0, 8);
      row.head = plan.head.slice(0, 8);
      row.notes = `scorecard child failed (exit ${child.status}): ${child.stderr.trim().split("\n").slice(-2).join(" ")}`;
      rows.push(row);
    } else {
      rows.push(JSON.parse(line.slice(6)) as Row);
    }
    process.stderr.write(`${plan.repo} ${plan.pr} done\n`);
  }
  NodeFS.writeFileSync(
    NodePath.join(outDir, "scorecard.csv"),
    `${[COLUMNS.map(csvCell).join(","), ...rows.map((row) => COLUMNS.map((name) => csvCell(row[name])).join(","))].join("\n")}\n`,
  );
  NodeFS.writeFileSync(NodePath.join(outDir, "scorecard.rows.json"), JSON.stringify(rows, null, 1));
  writeSummary(rows, outDir);
};

main();
