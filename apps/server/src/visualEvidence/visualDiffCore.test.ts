import { assert, describe, it } from "@effect/vitest";
import { JourneyId, StepId, type StepCapture } from "@t3tools/contracts";

import {
  alignRows,
  buildIncomparableReason,
  buildStepElementIndex,
  compareStepCaptures,
  diffScreens,
  explainRegions,
  explainUnlinked,
  linkBlocksInStep,
  parseCssRules,
  parsePatch,
  summarizeVisualDiff,
  toVisualHunk,
} from "./visualDiffCore.ts";
import { decodePng } from "./visualPng.ts";
import { BUILD, WHITE, element, encodePng, inRect } from "./visualEvidence.testkit.ts";

const PATCH = [
  "diff --git a/src/Card.tsx b/src/Card.tsx",
  "--- a/src/Card.tsx",
  "+++ b/src/Card.tsx",
  "@@ -3 +3 @@",
  "-  <h1>Old</h1>",
  "+  <h1>New</h1>",
  "@@ -9,0 +10 @@",
  "+// trailing note",
  "diff --git a/src/unused.tsx b/src/unused.tsx",
  "--- a/src/unused.tsx",
  "+++ b/src/unused.tsx",
  "@@ -1 +1 @@",
  "-export const a = <b>1</b>;",
  "+export const a = <b>2</b>;",
  "diff --git a/src/api.ts b/src/api.ts",
  "--- a/src/api.ts",
  "+++ b/src/api.ts",
  "@@ -5 +5 @@",
  "-const x = 1;",
  "+const x = 2;",
  "diff --git a/src/Card.module.css b/src/Card.module.css",
  "--- a/src/Card.module.css",
  "+++ b/src/Card.module.css",
  "@@ -2 +2 @@",
  "-  color: red;",
  "+  color: blue;",
  "diff --git a/src/Card.tsx b/src/Card.tsx",
  "--- a/src/Card.tsx",
  "+++ b/src/Card.tsx",
  "@@ -1,0 +2 @@",
  "+import { x } from './x';",
  "",
].join("\n");

const locator = { journeyId: JourneyId.make("j1"), stepId: StepId.make("s1") };

describe("parsePatch", () => {
  const blocks = parsePatch(PATCH);

  it("classifies each hunk", () => {
    assert.deepStrictEqual(
      blocks.map((block) => [block.file, block.kind]),
      [
        ["src/Card.tsx", "jsx"],
        ["src/Card.tsx", "comment"],
        ["src/unused.tsx", "jsx"],
        ["src/api.ts", "logic"],
        ["src/Card.module.css", "css"],
        ["src/Card.tsx", "import"],
      ],
    );
  });

  it("keeps head and base line ranges", () => {
    assert.deepStrictEqual(blocks[0]?.head, { start: 3, end: 3 });
    assert.deepStrictEqual(blocks[0]?.base, { start: 3, end: 3 });
    assert.strictEqual(blocks[1]?.base, null);
    assert.deepStrictEqual(toVisualHunk(blocks[1]!).side, "head");
  });

  it("anchors a pure deletion on the base side", () => {
    const deletion = parsePatch(
      [
        "diff --git a/src/Card.tsx b/src/Card.tsx",
        "--- a/src/Card.tsx",
        "+++ b/src/Card.tsx",
        "@@ -4,2 +3,0 @@",
        "-  <p>gone</p>",
        "-  <p>gone too</p>",
        "",
      ].join("\n"),
    );
    assert.strictEqual(deletion[0]?.head, null);
    assert.strictEqual(toVisualHunk(deletion[0]!).side, "base");
    assert.strictEqual(toVisualHunk(deletion[0]!).start, 4);
  });
});

describe("linkBlocksInStep", () => {
  const blocks = parsePatch(PATCH);
  const outer = element(
    "outer",
    { x: 0, y: 0, w: 100, h: 60 },
    { file: "src/Card.tsx", startLine: 1, endLine: 6 },
  );
  const inner = element(
    "inner",
    { x: 10, y: 10, w: 40, h: 10 },
    { file: "src/Card.tsx", startLine: 3, endLine: 3 },
  );
  const styled = element("styled", { x: 0, y: 40, w: 100, h: 10 }, null, ["Card_card__a1b2c"]);
  const index = buildStepElementIndex([outer, inner, styled]);
  const cssTokens = new Map<string, ReadonlyArray<string>>();

  it("links a changed line to the innermost element on the head side", () => {
    const links = linkBlocksInStep({ blocks, side: "head", index, locator, cssTokens });
    const forJsx = links.filter((link) => link.hunkId === blocks[0]?.hunkId);
    assert.strictEqual(forJsx.length, 1);
    assert.deepStrictEqual(forJsx[0]?.rect, { x: 10, y: 10, w: 40, h: 10 });
    assert.strictEqual(forJsx[0]?.side, "head");
  });

  it("skips comment and import hunks", () => {
    const links = linkBlocksInStep({ blocks, side: "head", index, locator, cssTokens });
    assert.isFalse(links.some((link) => link.hunkId === blocks[1]?.hunkId));
    assert.isFalse(links.some((link) => link.hunkId === blocks[5]?.hunkId));
  });

  it("matches a css-module rule to elements carrying its hashed class", () => {
    const rules = parseCssRules(".card { color: blue; }\n");
    assert.isAbove(rules.length, 0);
    const links = linkBlocksInStep({
      blocks,
      side: "head",
      index,
      locator,
      cssTokens: new Map([[`${blocks[4]?.hunkId}:head`, ["card"]]]),
    });
    const forCss = links.filter((link) => link.hunkId === blocks[4]?.hunkId);
    assert.strictEqual(forCss.length, 1);
    assert.strictEqual(forCss[0]?.eid, "styled");
  });

  it("reports a control hunk in an unrendered file as unlinked, with a reason per kind", () => {
    const links = linkBlocksInStep({ blocks, side: "head", index, locator, cssTokens });
    const reasons = explainUnlinked(blocks, links, new Set(["src/Card.tsx"]));
    const byId = new Map(reasons.map((entry) => [entry.hunkId, entry.reason]));
    assert.strictEqual(byId.get(blocks[2]!.hunkId), "file-not-rendered");
    assert.strictEqual(byId.get(blocks[1]!.hunkId), "comment-only");
    assert.strictEqual(byId.get(blocks[3]!.hunkId), "logic");
    assert.strictEqual(byId.get(blocks[5]!.hunkId), "import-only");
    assert.isFalse(byId.has(blocks[0]!.hunkId));
  });
});

const capture = (overrides: Partial<StepCapture> & { pixelHash: string }): StepCapture => {
  return {
    stepId: StepId.make("s1"),
    index: 0,
    title: "Card",
    url: "/",
    viewport: { width: 100, height: 60 },
    colorScheme: "light",
    state: null,
    screenshot: "sha256:aa" as StepCapture["screenshot"],
    aria: null,
    elements: "sha256:bb" as StepCapture["elements"],
    fixedRects: [],
    requests: [],
    ...overrides,
  };
};

describe("compareStepCaptures", () => {
  const stepId = StepId.make("s1");

  it("calls equal pixel hashes Unchanged", () => {
    const result = compareStepCaptures({
      stepId,
      base: capture({ pixelHash: "same" }),
      head: capture({ pixelHash: "same" }),
      incomparable: null,
    });
    assert.strictEqual(result._tag, "Resolved");
    if (result._tag === "Resolved") assert.strictEqual(result.diff._tag, "Unchanged");
  });

  it("calls a bundler mismatch Incomparable even when hashes differ", () => {
    const reason = buildIncomparableReason(BUILD, { ...BUILD, bundler: "vite" });
    assert.isNotNull(reason);
    const result = compareStepCaptures({
      stepId,
      base: capture({ pixelHash: "a" }),
      head: capture({ pixelHash: "b" }),
      incomparable: reason,
    });
    assert.strictEqual(result._tag, "Resolved");
    if (result._tag === "Resolved") assert.strictEqual(result.diff._tag, "Incomparable");
  });

  it("calls a mode mismatch Incomparable and a matching build comparable", () => {
    assert.isNotNull(buildIncomparableReason(BUILD, { ...BUILD, mode: "dev" }));
    assert.isNull(buildIncomparableReason(BUILD, { ...BUILD }));
  });

  it("calls a viewport mismatch Incomparable", () => {
    const result = compareStepCaptures({
      stepId,
      base: capture({ pixelHash: "a" }),
      head: capture({ pixelHash: "b", viewport: { width: 200, height: 60 } }),
      incomparable: null,
    });
    assert.strictEqual(result._tag === "Resolved" && result.diff._tag, "Incomparable");
  });

  it("marks one-sided steps Added or Removed", () => {
    const only = capture({ pixelHash: "a" });
    const added = compareStepCaptures({ stepId, base: undefined, head: only, incomparable: null });
    const removed = compareStepCaptures({
      stepId,
      base: only,
      head: undefined,
      incomparable: null,
    });
    assert.strictEqual(added._tag === "Resolved" && added.diff._tag, "Added");
    assert.strictEqual(removed._tag === "Resolved" && removed.diff._tag, "Removed");
  });

  it("asks for pixels when hashes differ on a comparable pair", () => {
    const result = compareStepCaptures({
      stepId,
      base: capture({ pixelHash: "a" }),
      head: capture({ pixelHash: "b" }),
      incomparable: null,
    });
    assert.strictEqual(result._tag, "NeedsPixels");
  });
});

describe("alignRows", () => {
  it("pairs identical rows and marks inserted head rows as new", () => {
    const base = Uint32Array.from([1, 2, 3, 4]);
    const head = Uint32Array.from([1, 2, 9, 9, 3, 4]);
    const { map, removed } = alignRows(base, head);
    assert.deepStrictEqual([...map], [0, 1, -1, -1, 2, 3]);
    assert.deepStrictEqual(removed, []);
  });

  it("reports base rows missing from head as removed runs", () => {
    const base = Uint32Array.from([1, 2, 7, 7, 7, 7, 3, 4]);
    const head = Uint32Array.from([1, 2, 3, 4]);
    const { removed } = alignRows(base, head);
    assert.deepStrictEqual(removed, [[2, 6]]);
  });
});

const solid = (
  width: number,
  height: number,
  paint?: (x: number, y: number) => readonly [number, number, number, number] | undefined,
) => decodePng(encodePng(width, height, (x, y) => paint?.(x, y) ?? WHITE));

describe("diffScreens", () => {
  it("finds nothing in identical images", async () => {
    const image = await solid(60, 60);
    const diff = diffScreens(image, await solid(60, 60));
    assert.strictEqual(diff.changedPixels, 0);
    assert.deepStrictEqual(diff.regions, []);
  });

  it("ignores pixels inside volatile rects but still reports changes elsewhere", async () => {
    const volatileRect = { x: 0, y: 0, w: 40, h: 40 };
    const base = await solid(80, 80);
    const noisy = await solid(80, 80, (x, y) =>
      inRect(x, y, volatileRect) ? [0, 0, 0, 255] : undefined,
    );
    assert.isAbove(diffScreens(base, noisy).changedPixels, 0);
    assert.isTrue(diffScreens(base, noisy, [volatileRect]).identical);
    const moved = await solid(80, 80, (x, y) =>
      inRect(x, y, volatileRect) || inRect(x, y, { x: 50, y: 50, w: 10, h: 10 })
        ? [0, 0, 0, 255]
        : undefined,
    );
    const diff = diffScreens(base, moved, [volatileRect]);
    assert.strictEqual(diff.changedPixels, 100);
  });

  it("treats a one level rasterization wobble as no change", async () => {
    const base = await solid(80, 80, () => [151, 189, 235, 255]);
    const head = await solid(80, 80, () => [152, 190, 236, 255]);
    assert.isTrue(diffScreens(base, head).identical);
  });

  it("treats a few stray differing pixels below the region floor as no change", async () => {
    const base = await solid(80, 80);
    const head = await solid(80, 80, (x, y) =>
      inRect(x, y, { x: 10, y: 10, w: 3, h: 1 }) ? [0, 0, 0, 255] : undefined,
    );
    assert.isTrue(diffScreens(base, head).identical);
  });

  it("still reports a one pixel wide color change on an otherwise stable page", async () => {
    const base = await solid(80, 80, (x, y) =>
      inRect(x, y, { x: 10, y: 10, w: 30, h: 1 }) ? [20, 20, 20, 255] : undefined,
    );
    const head = await solid(80, 80, (x, y) =>
      inRect(x, y, { x: 10, y: 10, w: 30, h: 1 }) ? [60, 60, 60, 255] : undefined,
    );
    const diff = diffScreens(base, head);
    assert.strictEqual(diff.identical, false);
    assert.strictEqual(diff.changedPixels, 30);
  });

  it("returns one changed region around a repainted rectangle", async () => {
    const rect = { x: 24, y: 24, w: 20, h: 12 };
    const base = await solid(80, 80);
    const head = await solid(80, 80, (x, y) => (inRect(x, y, rect) ? [0, 0, 0, 255] : undefined));
    const diff = diffScreens(base, head);
    assert.strictEqual(diff.regions.length, 1);
    assert.strictEqual(diff.regions[0]?.kind, "changed");
    assert.strictEqual(diff.changedPixels, rect.w * rect.h);
    const headRect = diff.regions[0]?.headRect;
    assert.isTrue(headRect !== null && headRect!.x <= rect.x && headRect!.y <= rect.y);
  });

  it("does not count content that only shifted down as changed", async () => {
    const rowColor = (id: number) => [id % 251, (id * 7) % 251, 90, 255] as const;
    const inserted = Array.from({ length: 16 }, (_, i) => 1000 + i);
    const baseIds = Array.from({ length: 100 }, (_, i) => i);
    const headIds = [...baseIds.slice(0, 40), ...inserted, ...baseIds.slice(40)];
    const base = await decodePng(encodePng(80, baseIds.length, (_, y) => rowColor(baseIds[y]!)));
    const head = await decodePng(encodePng(80, headIds.length, (_, y) => rowColor(headIds[y]!)));
    const diff = diffScreens(base, head);
    assert.isAtMost(diff.changedPixels, inserted.length * 80);
    assert.isAbove(diff.changedPixels, 0);
  });

  it("reports a removed band as a difference even when the remaining rows align exactly", async () => {
    const rowColor = (id: number) => [id % 251, (id * 7) % 251, 90, 255] as const;
    const baseIds = Array.from({ length: 100 }, (_, i) => i);
    const headIds = [...baseIds.slice(0, 20), ...baseIds.slice(44)];
    const base = await decodePng(encodePng(80, baseIds.length, (_, y) => rowColor(baseIds[y]!)));
    const head = await decodePng(encodePng(80, headIds.length, (_, y) => rowColor(headIds[y]!)));
    const diff = diffScreens(base, head);
    assert.strictEqual(diff.changedPixels, 0);
    assert.deepStrictEqual(
      diff.regions.map((region) => [region.kind, region.baseRect?.y, region.baseRect?.h]),
      [["removed", 20, 24]],
    );
    assert.isFalse(diff.identical);
    assert.isTrue(
      diffScreens(base, await decodePng(encodePng(80, 100, (_, y) => rowColor(y)))).identical,
    );
  });

  it("explains a region by the hunks whose elements sit under it", async () => {
    const rect = { x: 24, y: 24, w: 20, h: 12 };
    const diff = diffScreens(
      await solid(80, 80),
      await solid(80, 80, (x, y) => (inRect(x, y, rect) ? [0, 0, 0, 255] : undefined)),
    );
    const blocks = parsePatch(PATCH);
    const links = linkBlocksInStep({
      blocks: [blocks[0]!],
      side: "head",
      index: buildStepElementIndex([
        element(
          "e",
          { x: 20, y: 20, w: 40, h: 30 },
          { file: "src/Card.tsx", startLine: 3, endLine: 3 },
        ),
      ]),
      locator,
      cssTokens: new Map(),
    });
    const regions = explainRegions(StepId.make("s1"), diff, links);
    assert.deepStrictEqual(regions[0]?.hunkIds, [blocks[0]!.hunkId]);
    const unexplained = explainRegions(StepId.make("s1"), diff, []);
    assert.deepStrictEqual(unexplained[0]?.hunkIds, []);
  });
});

describe("summarizeVisualDiff", () => {
  it("counts unlinked hunks by reason and lists only steps that differ", () => {
    const summary = summarizeVisualDiff({
      base: "b",
      head: "h",
      hunks: [],
      links: [],
      unlinkedHunks: [{ hunkId: parsePatch(PATCH)[0]!.hunkId, reason: "comment-only" }],
      surfaces: [],
      elements: [],
      impacts: [],
      journeys: [
        {
          journeyId: JourneyId.make("j1"),
          title: "J",
          affected: false,
          steps: [
            {
              _tag: "Unchanged",
              stepId: StepId.make("s1"),
              title: "S",
              images: { base: null, head: null },
            },
          ],
        },
      ],
    } as never);
    assert.deepStrictEqual(summary.hunks.unlinkedByReason, { "comment-only": 1 });
    assert.deepStrictEqual(summary.journeys[0]?.changedSteps, []);
  });
});
