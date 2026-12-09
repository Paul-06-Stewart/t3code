import type {
  ChangedRegion,
  HunkId,
  HunkLink,
  JourneyDiff,
  ChangedElement,
  VisualCrop,
  StepDiff,
  StepImages,
  VisualDiffResult,
  VisualRect,
} from "@t3tools/contracts";

export type VisualDiffMode = "side-by-side" | "overlay" | "tint" | "states" | "appears";

export type ImageSide = "base" | "head";

const NO_IMAGES: StepImages = { base: null, head: null };

/** Changed: both commits rendered it and pixels differ. NotCompared: only one side has it, or the builds differ. */
export type JourneyStatus =
  | { readonly _tag: "Changed"; readonly steps: number }
  | { readonly _tag: "NotCompared" }
  | { readonly _tag: "Same" };

export function journeyStatus(journey: JourneyDiff): JourneyStatus {
  const changed = journey.steps.filter((step) => step._tag === "Changed").length;
  if (changed > 0) return { _tag: "Changed", steps: changed };
  return journey.steps.some((step) => step._tag !== "Unchanged")
    ? { _tag: "NotCompared" }
    : { _tag: "Same" };
}

const STATUS_RANK: Record<JourneyStatus["_tag"], number> = { Changed: 0, NotCompared: 1, Same: 2 };

export function orderJourneys(journeys: ReadonlyArray<JourneyDiff>): ReadonlyArray<JourneyDiff> {
  const rank = (journey: JourneyDiff) =>
    STATUS_RANK[journeyStatus(journey)._tag] * 2 + (journey.affected ? 0 : 1);
  return journeys
    .map((journey, index) => ({ journey, index, rank: rank(journey) }))
    .toSorted((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.journey);
}

export type JourneyGroups = Record<JourneyStatus["_tag"], ReadonlyArray<JourneyDiff>>;

export function groupJourneys(journeys: ReadonlyArray<JourneyDiff>): JourneyGroups {
  const groups: Record<JourneyStatus["_tag"], Array<JourneyDiff>> = {
    Changed: [],
    NotCompared: [],
    Same: [],
  };
  for (const journey of orderJourneys(journeys)) groups[journeyStatus(journey)._tag].push(journey);
  return groups;
}

export function stepImages(step: StepDiff): StepImages {
  switch (step._tag) {
    case "Unchanged":
    case "Changed":
    case "Added":
    case "Removed":
      return step.images;
    case "MissingEvidence":
    case "Incomparable":
      return NO_IMAGES;
  }
}

export function stepRegions(step: StepDiff): ReadonlyArray<ChangedRegion> {
  return step._tag === "Changed" ? step.regions : [];
}

export function firstInterestingStep(journey: JourneyDiff): StepDiff | undefined {
  return (
    journey.steps.find((step) => step._tag === "Changed") ??
    journey.steps.find((step) => step._tag !== "Unchanged") ??
    journey.steps[0]
  );
}

export function regionRect(region: ChangedRegion, side: ImageSide): VisualRect | null {
  return side === "base" ? region.baseRect : region.headRect;
}

export function highlightedLinks(
  links: ReadonlyArray<HunkLink>,
  hoveredHunkIds: ReadonlyArray<HunkId>,
): ReadonlyArray<HunkLink> {
  if (hoveredHunkIds.length === 0) return [];
  return links.filter((link) => hoveredHunkIds.includes(link.hunkId));
}

export interface HunkLookup {
  readonly hunkAt: (file: string, sides: ReadonlyArray<ImageSide>, line: number) => HunkId | null;
  readonly linkedCount: (file: string) => number;
}

export function createHunkLookup(result: VisualDiffResult): HunkLookup {
  const fileByHunk = new Map(result.hunks.map((hunk) => [hunk.hunkId, hunk.file]));
  return {
    hunkAt: (file, sides, line) =>
      result.hunks.find(
        (hunk) =>
          hunk.file === file && sides.includes(hunk.side) && hunk.start <= line && line <= hunk.end,
      )?.hunkId ?? null,
    linkedCount: (file) =>
      new Set(
        result.links
          .filter((link) => fileByHunk.get(link.hunkId) === file)
          .map((link) => `${link.journeyId}/${link.stepId}/${link.eid}`),
      ).size,
  };
}

const STATE_LABEL_ORDER = ["default", "mobile", "dark", "hover", "focus", "active"];

/** The crop's rect grown by `padding` pixels of context, kept inside the screenshot. */
export function cropFrame(crop: VisualCrop, padding: number): VisualRect {
  const x = Math.max(0, crop.rect.x - padding);
  const y = Math.max(0, crop.rect.y - padding);
  const right = Math.min(crop.size.width, crop.rect.x + crop.rect.w + padding);
  const bottom = Math.min(crop.size.height, crop.rect.y + crop.rect.h + padding);
  return { x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y) };
}

function fileBaseName(file: string): string {
  return file.slice(file.lastIndexOf("/") + 1);
}

export function elementTitle(element: Pick<ChangedElement, "tag" | "names">): string {
  const names = element.names.slice(0, 3).map((name) => `"${name}"`);
  const more = element.names.length > 3 ? ` +${element.names.length - 3}` : "";
  return names.length === 0 ? `<${element.tag}>` : `<${element.tag}> ${names.join(", ")}${more}`;
}

export function stateNames(states: ReadonlyArray<string>): string {
  return [...states]
    .sort((a, b) => STATE_LABEL_ORDER.indexOf(a) - STATE_LABEL_ORDER.indexOf(b))
    .join(", ");
}

export interface LinkedSelection {
  readonly title: string | null;
  readonly location: string;
}

/** Names what a hovered hunk drew on screen: its element and the hunk's file and line. */
export function linkedSelection(
  result: Pick<VisualDiffResult, "elements" | "hunks">,
  hunkIds: ReadonlyArray<HunkId>,
): LinkedSelection | null {
  if (hunkIds.length === 0) return null;
  const element = result.elements.find((candidate) =>
    candidate.hunkIds.some((hunkId) => hunkIds.includes(hunkId)),
  );
  const hunk = result.hunks.find((candidate) => hunkIds.includes(candidate.hunkId));
  const location =
    hunk !== undefined
      ? `${fileBaseName(hunk.file)}:${hunk.start}`
      : element !== undefined
        ? `${fileBaseName(element.source.file)}:${element.source.startLine}`
        : null;
  return location === null
    ? null
    : { title: element === undefined ? null : elementTitle(element), location };
}
