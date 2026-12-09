import {
  ElementId,
  HunkId,
  type BuildFingerprint,
  type ChangedRegion,
  type ElementRecord,
  type HunkKind,
  type HunkLink,
  type JourneyId,
  type SourceVia,
  type StepCapture,
  type StepDiff,
  type StepId,
  type UnlinkedReason,
  type VisualDiffResult,
  type VisualHunk,
  type VisualRect,
} from "@t3tools/contracts";
import type { PngImage } from "./visualPng.ts";

export type Side = "base" | "head";

export interface LineRange {
  readonly start: number;
  readonly end: number;
}

/** One contiguous change in the patch. `file` is the head path; a deleted file keeps its base path. */
export interface ChangeBlock {
  readonly hunkId: HunkId;
  readonly file: string;
  readonly baseFile: string;
  readonly kind: HunkKind;
  readonly head: LineRange | null;
  readonly base: LineRange | null;
  readonly headText: ReadonlyArray<string>;
  readonly baseText: ReadonlyArray<string>;
}

const MAX_BLOCKS = 4000;
const MAX_TEXT_LINES = 40;
const MAX_TEXT_LENGTH = 200;
const MAX_LINES_PER_BLOCK = 4000;
const MAX_LINKS_PER_HUNK_STEP = 24;
const MAX_REGIONS_PER_STEP = 40;
const REGION_CELL = 24;
const REGION_MIN_PIXELS = 4;
const REMOVED_RUN_MIN_ROWS = 4;
const LCS_CELL_LIMIT = 16_000_000;
const COLOR_THRESHOLD = 0.1;

const CSS_FILE = /\.(?:css|scss|less)$/;
const JSX_FILE = /\.(?:tsx|jsx)$/;
const CSS_MODULE_FILE = /\.module\.(?:css|scss|less)$/;
const IMPORT_START = /^(?:import\b|export\s+(?:type\s+)?(?:\*|\{)[^;]*\bfrom\b|\}\s*from\b)/;
const IMPORT_CONTINUATION = /^[\w$\s,{}*]+,?$/;

const stripPatchPath = (raw: string): string | null => {
  const value = raw.split("\t")[0] ?? raw;
  if (value === "/dev/null") return null;
  const unquoted = value.startsWith('"') ? safeUnquote(value) : value;
  return unquoted.replace(/^[ab]\//, "");
};

const safeUnquote = (value: string): string => {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "string" ? parsed : value;
  } catch {
    return value;
  }
};

const isCommentOnly = (lines: ReadonlyArray<string>): boolean => {
  let inBlock = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (inBlock) {
      if (line.includes("*/")) inBlock = false;
      continue;
    }
    if (line === "" || line.startsWith("//") || line.startsWith("<!--")) continue;
    if (line.startsWith("/*") || line.startsWith("{/*")) {
      if (!line.includes("*/")) inBlock = true;
      continue;
    }
    if (line.startsWith("*")) continue;
    return false;
  }
  return true;
};

const isImportOnly = (lines: ReadonlyArray<string>): boolean => {
  const code = lines.map((line) => line.trim()).filter((line) => line !== "");
  return (
    code.some((line) => IMPORT_START.test(line)) &&
    code.every((line) => IMPORT_START.test(line) || IMPORT_CONTINUATION.test(line))
  );
};

const classifyChange = (
  file: string,
  baseText: ReadonlyArray<string>,
  headText: ReadonlyArray<string>,
): HunkKind => {
  if (isCommentOnly(baseText) && isCommentOnly(headText)) return "comment";
  if (CSS_FILE.test(file)) return "css";
  if ([...baseText, ...headText].length > 0 && isImportOnly([...baseText, ...headText])) {
    return "import";
  }
  return JSX_FILE.test(file) ? "jsx" : "logic";
};

interface BlockDraft {
  file: string;
  baseFile: string;
  head: number[];
  base: number[];
  headText: string[];
  baseText: string[];
}

const toRange = (lines: ReadonlyArray<number>): LineRange | null =>
  lines.length === 0
    ? null
    : {
        start: lines[0] ?? 0,
        end: Math.min(lines.at(-1) ?? 0, (lines[0] ?? 0) + MAX_LINES_PER_BLOCK),
      };

/** Parses a unified patch into change blocks; context lines and hunk headers end a block. */
export const parsePatch = (patch: string): ReadonlyArray<ChangeBlock> => {
  const blocks: ChangeBlock[] = [];
  let baseFile: string | null = null;
  let headFile: string | null = null;
  let inFile = false;
  let oldLine = 0;
  let newLine = 0;
  let draft: BlockDraft | null = null;
  const flush = () => {
    if (draft !== null && blocks.length < MAX_BLOCKS) {
      const kind = classifyChange(draft.file, draft.baseText, draft.headText);
      blocks.push({
        hunkId: HunkId.make(`h${blocks.length + 1}`),
        file: draft.file,
        baseFile: draft.baseFile,
        kind,
        head: toRange(draft.head),
        base: toRange(draft.base),
        headText: draft.headText,
        baseText: draft.baseText,
      });
    }
    draft = null;
  };
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      flush();
      baseFile = null;
      headFile = null;
      inFile = false;
      continue;
    }
    if (!inFile && line.startsWith("--- ")) {
      baseFile = stripPatchPath(line.slice(4));
      continue;
    }
    if (!inFile && line.startsWith("+++ ")) {
      headFile = stripPatchPath(line.slice(4));
      inFile = true;
      continue;
    }
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header !== null) {
      flush();
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      continue;
    }
    if (!inFile || (baseFile === null && headFile === null)) continue;
    const marker = line[0];
    if (marker === "+" || marker === "-") {
      draft ??= {
        file: headFile ?? baseFile ?? "",
        baseFile: baseFile ?? headFile ?? "",
        head: [],
        base: [],
        headText: [],
        baseText: [],
      };
      const text = line.slice(1, 1 + MAX_TEXT_LENGTH);
      if (marker === "+") {
        draft.head.push(newLine++);
        if (draft.headText.length < MAX_TEXT_LINES) draft.headText.push(text);
      } else {
        draft.base.push(oldLine++);
        if (draft.baseText.length < MAX_TEXT_LINES) draft.baseText.push(text);
      }
    } else if (marker === " ") {
      flush();
      oldLine++;
      newLine++;
    }
  }
  flush();
  return blocks;
};

/** Head side for added and changed code; base side only when nothing remains in head. */
export const toVisualHunk = (block: ChangeBlock): VisualHunk => {
  const range = block.head ?? block.base ?? { start: 0, end: 0 };
  return {
    hunkId: block.hunkId,
    file: block.head === null ? block.baseFile : block.file,
    side: block.head === null ? "base" : "head",
    start: range.start,
    end: range.end,
    kind: block.kind,
  };
};

const blockFile = (block: ChangeBlock, side: Side): string =>
  side === "head" ? block.file : block.baseFile;
const blockRange = (block: ChangeBlock, side: Side): LineRange | null =>
  side === "head" ? block.head : block.base;

export interface SpanGroup {
  readonly startLine: number;
  readonly endLine: number;
  readonly hits: ReadonlyArray<{
    readonly index: number;
    readonly via: "build-stamp" | "call-stamp";
  }>;
}

/** Everything a step's element index offers for matching: spans by file and the elements themselves. */
export interface StepElementIndex {
  readonly elements: ReadonlyArray<ElementRecord>;
  readonly spansByFile: ReadonlyMap<string, ReadonlyArray<SpanGroup>>;
}

export const buildStepElementIndex = (elements: ReadonlyArray<ElementRecord>): StepElementIndex => {
  const files = new Map<
    string,
    Map<string, { group: SpanGroup; hits: SpanGroup["hits"][number][] }>
  >();
  const add = (
    index: number,
    via: "build-stamp" | "call-stamp",
    span: NonNullable<ElementRecord["source"]>,
  ) => {
    let perFile = files.get(span.file);
    if (perFile === undefined) {
      perFile = new Map();
      files.set(span.file, perFile);
    }
    const key = `${span.startLine}:${span.col}-${span.endLine}:${span.openTagEndLine}`;
    let entry = perFile.get(key);
    if (entry === undefined) {
      const hits: SpanGroup["hits"][number][] = [];
      entry = { group: { startLine: span.startLine, endLine: span.endLine, hits }, hits };
      perFile.set(key, entry);
    }
    if (!entry.hits.some((hit) => hit.index === index && hit.via === via)) {
      entry.hits.push({ index, via });
    }
  };
  elements.forEach((element, index) => {
    if (element.source !== null) add(index, "build-stamp", element.source);
    for (const call of element.calls) add(index, "call-stamp", call);
  });
  const spansByFile = new Map<string, ReadonlyArray<SpanGroup>>();
  for (const [file, perFile] of files) {
    spansByFile.set(
      file,
      [...perFile.values()].map((entry) => entry.group),
    );
  }
  return { elements, spansByFile };
};

export interface CssRule {
  readonly selector: string;
  readonly start: number;
  readonly end: number;
}

/** Brace-matched rules with their line spans; comments are blanked so braces inside them are ignored. */
export const parseCssRules = (source: string): ReadonlyArray<CssRule> => {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
  const rules: CssRule[] = [];
  const stack: Array<{ selector: string; start: number }> = [];
  let line = 1;
  let buffer = "";
  let bufferLine = 1;
  for (const char of text) {
    if (char === "{") {
      stack.push({ selector: buffer.trim(), start: bufferLine });
      buffer = "";
    } else if (char === "}") {
      const open = stack.pop();
      if (open !== undefined) rules.push({ ...open, end: line });
      buffer = "";
    } else if (char === ";") {
      buffer = "";
    } else {
      if (buffer.trim() === "" && char.trim() !== "") bufferLine = line;
      buffer += char;
    }
    if (char === "\n") line++;
  }
  return rules;
};

/** Class names the declarations in `range` style: the rightmost compound of the innermost rule's selectors. */
export const cssClassTokens = (
  rules: ReadonlyArray<CssRule>,
  range: LineRange,
): ReadonlyArray<string> => {
  const tokens = new Set<string>();
  for (let line = range.start; line <= range.end; line++) {
    const enclosing = rules
      .filter((rule) => !rule.selector.startsWith("@") && rule.start <= line && line <= rule.end)
      .sort((a, b) => a.end - a.start - (b.end - b.start));
    for (const rule of enclosing) {
      const found = rule.selector
        .split(",")
        .map(
          (part) =>
            part
              .trim()
              .split(/\s+|>|\+|~/)
              .filter(Boolean)
              .pop() ?? "",
        )
        .flatMap((part) => (part.match(/\.([A-Za-z0-9_-]+)/g) ?? []).map((name) => name.slice(1)));
      if (found.length > 0) {
        for (const name of found) tokens.add(name);
        break;
      }
    }
  }
  return [...tokens];
};

const classMatches = (classes: ReadonlyArray<string>, token: string, moduleStem: string | null) =>
  classes.some((name) =>
    moduleStem === null
      ? name === token
      : name.startsWith(`${moduleStem}_${token}__`) || name.startsWith(`_${token}_`),
  );

const moduleStemOf = (file: string): string | null =>
  CSS_MODULE_FILE.test(file)
    ? (file.split("/").pop() ?? file).replace(/\.module\.(?:css|scss|less)$/, "")
    : null;

export const cssTokenKey = (hunkId: HunkId, side: Side) => `${hunkId}:${side}`;

export interface StepLocator {
  readonly journeyId: JourneyId;
  readonly stepId: StepId;
}

const area = (rect: VisualRect) => rect.w * rect.h;

/** Links each block's lines on one side of one step to the elements rendered from them. */
export const linkBlocksInStep = (input: {
  readonly blocks: ReadonlyArray<ChangeBlock>;
  readonly side: Side;
  readonly index: StepElementIndex;
  readonly locator: StepLocator;
  readonly cssTokens: ReadonlyMap<string, ReadonlyArray<string>>;
}): ReadonlyArray<HunkLink> => {
  const links: HunkLink[] = [];
  const { elements, spansByFile } = input.index;
  for (const block of input.blocks) {
    const range = blockRange(block, input.side);
    if (range === null || block.kind === "comment" || block.kind === "import") continue;
    const file = blockFile(block, input.side);
    const matched = new Map<number, { via: SourceVia; confidence: number }>();
    if (block.kind === "css") {
      const tokens = input.cssTokens.get(cssTokenKey(block.hunkId, input.side)) ?? [];
      const stem = moduleStemOf(file);
      elements.forEach((element, index) => {
        if (tokens.some((token) => classMatches(element.classes, token, stem))) {
          matched.set(index, { via: "css-class", confidence: 0.6 });
        }
      });
    } else {
      const spans = spansByFile.get(file);
      if (spans === undefined) continue;
      const chosen = new Set<SpanGroup>();
      const last = Math.min(range.end, range.start + MAX_LINES_PER_BLOCK);
      for (let line = range.start; line <= last; line++) {
        let best: SpanGroup | null = null;
        for (const span of spans) {
          if (line < span.startLine || line > span.endLine) continue;
          if (best === null || span.endLine - span.startLine < best.endLine - best.startLine) {
            best = span;
          }
        }
        if (best !== null) chosen.add(best);
      }
      for (const span of chosen) {
        for (const hit of span.hits) {
          const existing = matched.get(hit.index);
          if (existing !== undefined && existing.via === "build-stamp") continue;
          matched.set(
            hit.index,
            hit.via === "build-stamp"
              ? { via: "build-stamp", confidence: 1 }
              : { via: "call-stamp", confidence: 0.85 },
          );
        }
      }
    }
    const ranked = [...matched.entries()]
      .map(([index, match]) => ({ element: elements[index], ...match }))
      .filter(
        (entry): entry is typeof entry & { element: ElementRecord } => entry.element !== undefined,
      )
      .sort((a, b) => b.confidence - a.confidence || area(b.element.rect) - area(a.element.rect))
      .slice(0, MAX_LINKS_PER_HUNK_STEP);
    for (const entry of ranked) {
      links.push({
        hunkId: block.hunkId,
        eid: ElementId.make(entry.element.eid),
        side: input.side,
        journeyId: input.locator.journeyId,
        stepId: input.locator.stepId,
        rect: entry.element.rect,
        confidence: entry.confidence,
        via: entry.via,
      });
    }
  }
  return links;
};

/** Why each hunk with no link has none. A hunk that links anywhere is not listed. */
export const explainUnlinked = (
  blocks: ReadonlyArray<ChangeBlock>,
  links: ReadonlyArray<HunkLink>,
  renderedFiles: ReadonlySet<string>,
): ReadonlyArray<{ readonly hunkId: HunkId; readonly reason: UnlinkedReason }> => {
  const linked = new Set(links.map((link) => link.hunkId));
  const out: Array<{ hunkId: HunkId; reason: UnlinkedReason }> = [];
  for (const block of blocks) {
    if (linked.has(block.hunkId)) continue;
    out.push({ hunkId: block.hunkId, reason: unlinkedReason(block, renderedFiles) });
  }
  return out;
};

const unlinkedReason = (block: ChangeBlock, renderedFiles: ReadonlySet<string>): UnlinkedReason => {
  switch (block.kind) {
    case "comment":
      return "comment-only";
    case "import":
      return "import-only";
    case "logic":
      return "logic";
    case "css":
      return "file-not-rendered";
    case "jsx": {
      if (!renderedFiles.has(block.file) && !renderedFiles.has(block.baseFile)) {
        return "file-not-rendered";
      }
      return [...block.headText, ...block.baseText].some((line) => /<[A-Z]/.test(line))
        ? "no-prop-spread"
        : "state-not-reached";
    }
  }
};

export const buildIncomparableReason = (
  base: BuildFingerprint,
  head: BuildFingerprint,
): string | null => {
  if (base.bundler !== head.bundler) {
    return `Captured with different bundlers (${base.bundler} and ${head.bundler}); their renders differ.`;
  }
  if (base.mode !== head.mode) {
    return `Captured in different modes (${base.mode} and ${head.mode}); their renders differ.`;
  }
  return null;
};

export type StepComparison =
  | { readonly _tag: "Resolved"; readonly diff: StepDiff }
  | { readonly _tag: "NeedsPixels"; readonly base: StepCapture; readonly head: StepCapture };

/** Everything decidable without decoding pixels. Equal `pixelHash` means identical renders. */
export const compareStepCaptures = (input: {
  readonly stepId: StepId;
  readonly base: StepCapture | undefined;
  readonly head: StepCapture | undefined;
  readonly incomparable: string | null;
}): StepComparison => {
  const { base, head, stepId } = input;
  if (head === undefined && base === undefined) {
    throw new Error("A step needs at least one side.");
  }
  if (head === undefined && base !== undefined) {
    return {
      _tag: "Resolved",
      diff: {
        _tag: "Removed",
        stepId,
        title: base.title,
        images: { base: base.screenshot, head: null },
      },
    };
  }
  if (base === undefined && head !== undefined) {
    return {
      _tag: "Resolved",
      diff: {
        _tag: "Added",
        stepId,
        title: head.title,
        images: { base: null, head: head.screenshot },
      },
    };
  }
  if (base === undefined || head === undefined) throw new Error("unreachable");
  const mismatch =
    input.incomparable ??
    (base.viewport.width !== head.viewport.width || base.viewport.height !== head.viewport.height
      ? "Captured at different viewport sizes."
      : base.colorScheme !== head.colorScheme
        ? "Captured with different color schemes."
        : base.state !== head.state
          ? "Captured in different interaction states."
          : null);
  if (mismatch !== null) {
    return {
      _tag: "Resolved",
      diff: { _tag: "Incomparable", stepId, title: head.title, reason: mismatch },
    };
  }
  if (base.pixelHash === head.pixelHash) {
    return {
      _tag: "Resolved",
      diff: {
        _tag: "Unchanged",
        stepId,
        title: head.title,
        images: { base: base.screenshot, head: head.screenshot },
      },
    };
  }
  return { _tag: "NeedsPixels", base, head };
};

export interface RawRegion {
  readonly kind: "added" | "removed" | "changed";
  readonly baseRect: VisualRect | null;
  readonly headRect: VisualRect | null;
  readonly pixels: number;
}

export interface ScreenDiff {
  readonly changedPixels: number;
  readonly identical: boolean;
  readonly regions: ReadonlyArray<RawRegion>;
}

interface RowAlignment {
  /** For each head row, the base row it matches or pairs with; -1 when the row is new. */
  readonly map: Int32Array;
  /** Runs of base rows with no head counterpart, as [start, end). */
  readonly removed: ReadonlyArray<readonly [number, number]>;
}

const hashRows = (image: PngImage, ignore: ReadonlyArray<VisualRect> = []): Uint32Array => {
  const words = new Uint32Array(
    image.data.buffer,
    image.data.byteOffset,
    image.width * image.height,
  );
  const hashes = new Uint32Array(image.height);
  for (let y = 0; y < image.height; y++) {
    let hash = 2166136261;
    const offset = y * image.width;
    for (let x = 0; x < image.width; x++) {
      const masked = ignore.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
      hash = Math.imul(hash ^ (masked ? 0 : (words[offset + x] ?? 0)), 16777619);
    }
    hashes[y] = hash >>> 0;
  }
  return hashes;
};

const runsOf = (indexes: ReadonlyArray<number>): Array<readonly [number, number]> => {
  const runs: Array<[number, number]> = [];
  for (const index of indexes) {
    const run = runs.at(-1);
    if (run !== undefined && run[1] === index) run[1] = index + 1;
    else runs.push([index, index + 1]);
  }
  return runs;
};

/**
 * Warps base rows onto head rows by LCS over row hashes, so content that only moved vertically
 * (a taller element above it) is not counted as changed. Gaps between matched rows pair up in
 * order; leftover head rows are new and leftover base rows are removed.
 */
export const alignRows = (base: Uint32Array, head: Uint32Array): RowAlignment => {
  const n = base.length;
  const m = head.length;
  const map = new Int32Array(m).fill(-1);
  let prefix = 0;
  while (prefix < n && prefix < m && base[prefix] === head[prefix]) {
    map[prefix] = prefix;
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    base[n - 1 - suffix] === head[m - 1 - suffix]
  ) {
    map[m - 1 - suffix] = n - 1 - suffix;
    suffix++;
  }
  const baseCount = n - prefix - suffix;
  const headCount = m - prefix - suffix;
  const removed: number[] = [];
  if (baseCount === 0) return { map, removed: [] };
  if (headCount === 0) {
    for (let i = 0; i < baseCount; i++) removed.push(prefix + i);
    return { map, removed: runsOf(removed) };
  }
  const pairGap = (gapBase: number[], gapHead: number[]) => {
    const paired = Math.min(gapBase.length, gapHead.length);
    for (let k = 0; k < paired; k++) map[gapHead[k] as number] = gapBase[k] as number;
    for (let k = paired; k < gapBase.length; k++) removed.push(gapBase[k] as number);
  };
  if (baseCount * headCount > LCS_CELL_LIMIT) {
    pairGap(
      Array.from({ length: baseCount }, (_, i) => prefix + i),
      Array.from({ length: headCount }, (_, i) => prefix + i),
    );
    return { map, removed: runsOf(removed) };
  }
  const width = headCount + 1;
  const table = new Uint16Array((baseCount + 1) * width);
  for (let i = baseCount - 1; i >= 0; i--) {
    for (let j = headCount - 1; j >= 0; j--) {
      table[i * width + j] =
        base[prefix + i] === head[prefix + j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  let i = 0;
  let j = 0;
  let gapBase: number[] = [];
  let gapHead: number[] = [];
  while (i < baseCount && j < headCount) {
    if (base[prefix + i] === head[prefix + j]) {
      pairGap(gapBase, gapHead);
      gapBase = [];
      gapHead = [];
      map[prefix + j] = prefix + i;
      i++;
      j++;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      gapBase.push(prefix + i++);
    } else {
      gapHead.push(prefix + j++);
    }
  }
  while (i < baseCount) gapBase.push(prefix + i++);
  while (j < headCount) gapHead.push(prefix + j++);
  pairGap(gapBase, gapHead);
  return { map, removed: runsOf(removed.sort((a, b) => a - b)) };
};

const NOISE_CHANNEL_DELTA = 2;

const MAX_DELTA = 35215 * COLOR_THRESHOLD * COLOR_THRESHOLD;

const blend = (channel: number, alpha: number) => 255 + ((channel - 255) * alpha) / 255;

/** Perceptual pixel difference in YIQ space, the metric pixelmatch uses, without its antialias pass. */
const pixelsDiffer = (a: Uint8Array, ai: number, b: Uint8Array, bi: number): boolean => {
  if (
    Math.abs((a[ai] ?? 255) - (b[bi] ?? 255)) <= NOISE_CHANNEL_DELTA &&
    Math.abs((a[ai + 1] ?? 255) - (b[bi + 1] ?? 255)) <= NOISE_CHANNEL_DELTA &&
    Math.abs((a[ai + 2] ?? 255) - (b[bi + 2] ?? 255)) <= NOISE_CHANNEL_DELTA &&
    Math.abs((a[ai + 3] ?? 255) - (b[bi + 3] ?? 255)) <= NOISE_CHANNEL_DELTA
  )
    return false;
  const aa = a[ai + 3] ?? 255;
  const ba = b[bi + 3] ?? 255;
  const ar = blend(a[ai] ?? 255, aa);
  const ag = blend(a[ai + 1] ?? 255, aa);
  const ab = blend(a[ai + 2] ?? 255, aa);
  const br = blend(b[bi] ?? 255, ba);
  const bg = blend(b[bi + 1] ?? 255, ba);
  const bb = blend(b[bi + 2] ?? 255, ba);
  const y = (ar - br) * 0.29889531 + (ag - bg) * 0.58662247 + (ab - bb) * 0.11448223;
  const i = (ar - br) * 0.59597799 - (ag - bg) * 0.2741761 - (ab - bb) * 0.32180189;
  const q = (ar - br) * 0.21147017 - (ag - bg) * 0.52261711 + (ab - bb) * 0.31114694;
  return 0.5053 * y * y + 0.299 * i * i + 0.1957 * q * q > MAX_DELTA;
};

const WHITE = new Uint8Array([255, 255, 255, 255]);

const clusterCells = (
  counts: Uint32Array,
  cellsWide: number,
  cellsHigh: number,
): Array<{ x0: number; y0: number; x1: number; y1: number; pixels: number }> => {
  const seen = new Uint8Array(counts.length);
  const clusters: Array<{ x0: number; y0: number; x1: number; y1: number; pixels: number }> = [];
  for (let start = 0; start < counts.length; start++) {
    if (seen[start] === 1 || (counts[start] ?? 0) < REGION_MIN_PIXELS) continue;
    const cluster = { x0: Infinity, y0: Infinity, x1: -1, y1: -1, pixels: 0 };
    const stack = [start];
    seen[start] = 1;
    while (stack.length > 0) {
      const cell = stack.pop() as number;
      const cx = cell % cellsWide;
      const cy = (cell / cellsWide) | 0;
      cluster.pixels += counts[cell] ?? 0;
      cluster.x0 = Math.min(cluster.x0, cx);
      cluster.y0 = Math.min(cluster.y0, cy);
      cluster.x1 = Math.max(cluster.x1, cx);
      cluster.y1 = Math.max(cluster.y1, cy);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= cellsWide || ny >= cellsHigh) continue;
          const next = ny * cellsWide + nx;
          if (seen[next] === 0 && (counts[next] ?? 0) >= REGION_MIN_PIXELS) {
            seen[next] = 1;
            stack.push(next);
          }
        }
      }
    }
    clusters.push(cluster);
  }
  return clusters;
};

/**
 * Pixel-diffs two screenshots in head coordinates. Equal widths get row alignment first.
 * Changed pixels bin into 24px cells; neighbouring busy cells flood-fill into regions.
 */
export const diffScreens = (
  base: PngImage,
  head: PngImage,
  ignore: ReadonlyArray<VisualRect> = [],
): ScreenDiff => {
  const ignored = (x: number, y: number) =>
    ignore.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
  const aligned = base.width === head.width;
  const width = aligned ? head.width : Math.max(base.width, head.width);
  const height = aligned ? head.height : Math.max(base.height, head.height);
  const cellsWide = Math.ceil(width / REGION_CELL);
  const cellsHigh = Math.ceil(height / REGION_CELL);
  const counts = new Uint32Array(cellsWide * cellsHigh);
  const alignment = aligned ? alignRows(hashRows(base, ignore), hashRows(head, ignore)) : null;
  const baseWords = new Uint32Array(
    base.data.buffer,
    base.data.byteOffset,
    base.width * base.height,
  );
  const headWords = new Uint32Array(
    head.data.buffer,
    head.data.byteOffset,
    head.width * head.height,
  );
  let changed = 0;
  for (let y = 0; y < height; y++) {
    const cellRow = ((y / REGION_CELL) | 0) * cellsWide;
    if (alignment !== null) {
      const baseRow = alignment.map[y] ?? -1;
      if (baseRow < 0) {
        for (let x = 0; x < width; x++) counts[cellRow + ((x / REGION_CELL) | 0)]!++;
        changed += width;
        continue;
      }
      for (let x = 0; x < width; x++) {
        const bi = baseRow * width + x;
        const hi = y * width + x;
        if (baseWords[bi] === headWords[hi]) continue;
        if (pixelsDiffer(base.data, bi * 4, head.data, hi * 4) && !ignored(x, y)) {
          counts[cellRow + ((x / REGION_CELL) | 0)]!++;
          changed++;
        }
      }
      continue;
    }
    for (let x = 0; x < width; x++) {
      const inBase = x < base.width && y < base.height;
      const inHead = x < head.width && y < head.height;
      const differs =
        inBase && inHead
          ? baseWords[y * base.width + x] !== headWords[y * head.width + x] &&
            pixelsDiffer(base.data, (y * base.width + x) * 4, head.data, (y * head.width + x) * 4)
          : pixelsDiffer(
              inBase ? base.data : WHITE,
              inBase ? (y * base.width + x) * 4 : 0,
              inHead ? head.data : WHITE,
              inHead ? (y * head.width + x) * 4 : 0,
            );
      if (differs && !ignored(x, y)) {
        counts[cellRow + ((x / REGION_CELL) | 0)]!++;
        changed++;
      }
    }
  }
  const regions: RawRegion[] = [];
  for (const cluster of clusterCells(counts, cellsWide, cellsHigh)) {
    const x = cluster.x0 * REGION_CELL;
    const y = cluster.y0 * REGION_CELL;
    const w = Math.min((cluster.x1 + 1) * REGION_CELL, width) - x;
    const bottom = Math.min((cluster.y1 + 1) * REGION_CELL, height);
    if (alignment !== null) {
      let unmapped = 0;
      let low = Infinity;
      let high = -1;
      for (let row = y; row < bottom; row++) {
        const baseRow = alignment.map[row] ?? -1;
        if (baseRow < 0) unmapped++;
        else {
          low = Math.min(low, baseRow);
          high = Math.max(high, baseRow);
        }
      }
      const rows = bottom - y;
      const added = unmapped * 2 >= rows || high < 0;
      regions.push({
        kind: added ? "added" : "changed",
        headRect: { x, y, w, h: rows },
        baseRect: added ? null : { x, y: low, w, h: high - low + 1 },
        pixels: cluster.pixels,
      });
      continue;
    }
    const clip = (image: PngImage): VisualRect | null => {
      const cw = Math.min(x + w, image.width) - x;
      const ch = Math.min(bottom, image.height) - y;
      return cw > 0 && ch > 0 ? { x, y, w: cw, h: ch } : null;
    };
    const headRect = clip(head);
    const baseRect = clip(base);
    regions.push({
      kind: baseRect === null ? "added" : headRect === null ? "removed" : "changed",
      headRect,
      baseRect,
      pixels: cluster.pixels,
    });
  }
  if (alignment !== null) {
    for (const [start, end] of alignment.removed) {
      if (end - start < REMOVED_RUN_MIN_ROWS) continue;
      regions.push({
        kind: "removed",
        headRect: null,
        baseRect: { x: 0, y: start, w: base.width, h: end - start },
        pixels: (end - start) * base.width,
      });
    }
  }
  regions.sort((a, b) => b.pixels - a.pixels);
  const identical =
    regions.length === 0 && base.width === head.width && base.height === head.height;
  return { changedPixels: changed, identical, regions };
};

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/** The part of a rect inside the screenshot, in whole pixels; null when nothing of it is on screen. */
export const clipRect = (rect: VisualRect, size: ImageSize): VisualRect | null => {
  const left = Math.max(0, Math.floor(rect.x));
  const top = Math.max(0, Math.floor(rect.y));
  const right = Math.min(size.width, Math.ceil(rect.x + rect.w));
  const bottom = Math.min(size.height, Math.ceil(rect.y + rect.h));
  return right <= left || bottom <= top
    ? null
    : { x: left, y: top, w: right - left, h: bottom - top };
};

export const unionRect = (rects: ReadonlyArray<VisualRect>): VisualRect | null => {
  if (rects.length === 0) return null;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.w));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
};

/** Whether two crops show the same pixels. Crops of different sizes never match. */
export const cropsEqual = (
  a: PngImage,
  aRect: VisualRect,
  b: PngImage,
  bRect: VisualRect,
): boolean => {
  const ra = clipRect(aRect, a);
  const rb = clipRect(bRect, b);
  if (ra === null || rb === null || ra.w !== rb.w || ra.h !== rb.h) return false;
  for (let y = 0; y < ra.h; y++) {
    const rowA = ((ra.y + y) * a.width + ra.x) * 4;
    const rowB = ((rb.y + y) * b.width + rb.x) * 4;
    for (let i = 0; i < ra.w * 4; i++) {
      if (a.data[rowA + i] !== b.data[rowB + i]) return false;
    }
  }
  return true;
};

const overlaps = (a: VisualRect, b: VisualRect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** A region is explained by hunks whose linked elements sit under it, on the side the region lives on. */
export const explainRegions = (
  stepId: StepId,
  diff: ScreenDiff,
  stepLinks: ReadonlyArray<HunkLink>,
): ReadonlyArray<ChangedRegion> => {
  const total = diff.regions.reduce((sum, region) => sum + region.pixels, 0);
  return diff.regions.slice(0, MAX_REGIONS_PER_STEP).map((region, index) => {
    const hunkIds = new Set<HunkId>();
    for (const link of stepLinks) {
      const rect = link.side === "head" ? region.headRect : region.baseRect;
      if (rect !== null && overlaps(rect, link.rect)) hunkIds.add(link.hunkId);
    }
    return {
      regionId: `${stepId}:r${index + 1}`,
      kind: region.kind,
      baseRect: region.baseRect,
      headRect: region.headRect,
      pixelShare: total === 0 ? 0 : region.pixels / total,
      hunkIds: [...hunkIds],
      captions: [],
    };
  });
};

const stepNeedsAttention = (step: StepDiff) =>
  step._tag === "Changed" || step._tag === "Added" || step._tag === "Removed";

export const isJourneyAffected = (steps: ReadonlyArray<StepDiff>): boolean =>
  steps.some(stepNeedsAttention);

export interface VisualDiffSummary {
  readonly base: string;
  readonly head: string;
  readonly hunks: {
    readonly total: number;
    readonly linked: number;
    readonly unlinked: number;
    readonly unlinkedByReason: Readonly<Record<string, number>>;
  };
  readonly links: number;
  readonly journeys: ReadonlyArray<{
    readonly journeyId: string;
    readonly title: string;
    readonly affected: boolean;
    readonly changedSteps: ReadonlyArray<{
      readonly stepId: string;
      readonly title: string;
      readonly status: Exclude<StepDiff["_tag"], "Unchanged">;
      readonly regions: number;
      readonly unexplainedRegions: number;
      readonly reason?: string;
    }>;
  }>;
}

/** A compact read for agents: counts and the steps that differ, never pixels or rects. */
export const summarizeVisualDiff = (result: VisualDiffResult): VisualDiffSummary => {
  const unlinkedByReason: Record<string, number> = {};
  for (const entry of result.unlinkedHunks) {
    unlinkedByReason[entry.reason] = (unlinkedByReason[entry.reason] ?? 0) + 1;
  }
  return {
    base: result.base,
    head: result.head,
    hunks: {
      total: result.hunks.length,
      linked: result.hunks.length - result.unlinkedHunks.length,
      unlinked: result.unlinkedHunks.length,
      unlinkedByReason,
    },
    links: result.links.length,
    journeys: result.journeys.map((journey) => ({
      journeyId: journey.journeyId,
      title: journey.title,
      affected: journey.affected,
      changedSteps: journey.steps
        .filter(
          (step): step is Exclude<StepDiff, { readonly _tag: "Unchanged" }> =>
            step._tag !== "Unchanged",
        )
        .map((step) => ({
          stepId: step.stepId,
          title: step.title,
          status: step._tag,
          regions: step._tag === "Changed" ? step.regions.length : 0,
          unexplainedRegions:
            step._tag === "Changed"
              ? step.regions.filter((region) => region.hunkIds.length === 0).length
              : 0,
          ...(step._tag === "Incomparable"
            ? { reason: step.reason }
            : step._tag === "MissingEvidence"
              ? { reason: `${step.side} screenshot is missing` }
              : {}),
        })),
    })),
  };
};
