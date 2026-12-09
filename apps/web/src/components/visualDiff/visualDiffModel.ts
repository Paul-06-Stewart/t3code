import type {
  BackendUnlinkedReason,
  ChangedRegion,
  HunkId,
  HunkLink,
  JourneyDiff,
  PrimitiveSurface,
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

export interface SurfaceRow {
  readonly key: string;
  readonly before: PrimitiveSurface | null;
  readonly after: PrimitiveSurface;
}

/**
 * Surfaces of one component are paired in order: with two entries the first is the base capture
 * and the second the head capture; a lone entry is the head capture.
 */
export function surfaceRows(surfaces: ReadonlyArray<PrimitiveSurface>): ReadonlyArray<SurfaceRow> {
  const groups = new Map<string, PrimitiveSurface[]>();
  for (const surface of surfaces) {
    const key = `${surface.component.file}:${surface.component.startLine}`;
    groups.set(key, [...(groups.get(key) ?? []), surface]);
  }
  return [...groups].flatMap(([key, group]) => {
    const after = group.at(-1);
    return after === undefined
      ? []
      : [{ key, before: group.length > 1 ? (group[0] ?? null) : null, after }];
  });
}

export interface ImpactScreen {
  readonly journeyId: string;
  readonly stepId: string;
  readonly journeyTitle: string;
  readonly stepTitle: string;
  readonly observed: boolean;
  readonly elements: number;
}

export interface HunkImpact {
  readonly hunkId: HunkId;
  readonly file: string;
  readonly symbol: string;
  readonly screens: ReadonlyArray<ImpactScreen>;
  readonly observed: number;
}

export interface UnlinkedImpact {
  readonly hunkId: HunkId;
  readonly file: string;
  readonly symbol: string;
  readonly reason: BackendUnlinkedReason;
}

/** Logic hunks split into those that link to screens and those that say why they do not. */
export function logicImpacts(result: VisualDiffResult): {
  readonly linked: ReadonlyArray<HunkImpact>;
  readonly unlinked: ReadonlyArray<UnlinkedImpact>;
} {
  const fileByHunk = new Map(result.hunks.map((hunk) => [hunk.hunkId, hunk.file]));
  const linked = hunkImpacts(result);
  const linkedIds = new Set(linked.map((impact) => impact.hunkId));
  const unlinked = result.impacts.flatMap((impact) =>
    linkedIds.has(impact.hunkId)
      ? []
      : [
          {
            hunkId: impact.hunkId,
            file: fileByHunk.get(impact.hunkId) ?? "",
            symbol: impact.symbol,
            reason: impact.unlinked ?? "no-step-calls-endpoint",
          },
        ],
  );
  return { linked, unlinked };
}

export function hunkImpacts(result: VisualDiffResult): ReadonlyArray<HunkImpact> {
  const fileByHunk = new Map(result.hunks.map((hunk) => [hunk.hunkId, hunk.file]));
  const titles = new Map<string, readonly [string, string]>(
    result.journeys.flatMap((journey) =>
      journey.steps.map(
        (step) => [`${journey.journeyId}/${step.stepId}`, [journey.title, step.title]] as const,
      ),
    ),
  );
  return result.impacts.flatMap((impact) => {
    const screens = new Map<string, ImpactScreen>();
    for (const surface of impact.surfaces) {
      if (surface.journeyId === null || surface.stepId === null) continue;
      const key = `${surface.journeyId}/${surface.stepId}`;
      const [journeyTitle, stepTitle] = titles.get(key) ?? [surface.journeyId, surface.stepId];
      const known = screens.get(key);
      screens.set(key, {
        journeyId: surface.journeyId,
        stepId: surface.stepId,
        journeyTitle,
        stepTitle,
        observed: (known?.observed ?? false) || surface.observed,
        elements: (known?.elements ?? 0) + (surface.eid === null ? 0 : 1),
      });
    }
    if (screens.size === 0) return [];
    const ordered = [...screens.values()].toSorted(
      (a, b) => Number(b.observed) - Number(a.observed),
    );
    return [
      {
        hunkId: impact.hunkId,
        file: fileByHunk.get(impact.hunkId) ?? "",
        symbol: impact.symbol,
        screens: ordered,
        observed: ordered.filter((screen) => screen.observed).length,
      },
    ];
  });
}

export interface HunkLookup {
  readonly hunkAt: (file: string, sides: ReadonlyArray<ImageSide>, line: number) => HunkId | null;
  readonly linkedCount: (file: string) => number;
  readonly impactOf: (hunkId: HunkId) => HunkImpact | null;
}

export function createHunkLookup(result: VisualDiffResult): HunkLookup {
  const fileByHunk = new Map(result.hunks.map((hunk) => [hunk.hunkId, hunk.file]));
  const impactByHunk = new Map(hunkImpacts(result).map((impact) => [impact.hunkId, impact]));
  return {
    impactOf: (hunkId) => impactByHunk.get(hunkId) ?? null,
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

type Appearance = PrimitiveSurface["appearances"][number];

export function groupAppearances(
  appearances: ReadonlyArray<Appearance>,
): ReadonlyMap<Appearance["journeyId"], ReadonlyArray<Appearance>> {
  const groups = new Map<Appearance["journeyId"], Appearance[]>();
  for (const appearance of appearances) {
    groups.set(appearance.journeyId, [...(groups.get(appearance.journeyId) ?? []), appearance]);
  }
  return groups;
}
