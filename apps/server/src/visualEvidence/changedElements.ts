import type {
  ChangedElement,
  ElementAppearance,
  ElementRecord,
  ElementStateMissing,
  ElementStateRow,
  HunkId,
  HunkLink,
  JourneyId,
  PrimitiveSurface,
  SourceSpan,
  StepCapture,
  StepId,
  VisualBlobRef,
  VisualCrop,
  VisualRect,
  VisualStateName,
} from "@t3tools/contracts";

import {
  clipRect,
  unionRect,
  type ChangeBlock,
  type ImageSize,
  type Side,
  type StepElementIndex,
} from "./visualDiffCore.ts";

const STATE_ORDER: ReadonlyArray<VisualStateName> = [
  "default",
  "mobile",
  "dark",
  "hover",
  "focus",
  "active",
  "disabled",
  "error",
  "loading",
];
const MAX_NAMES = 6;
const MAX_NAME_LENGTH = 60;
const BAND_AREA_FACTOR = 6;

export interface StepPair {
  readonly journeyId: JourneyId;
  readonly stepId: StepId;
  readonly base: StepCapture | undefined;
  readonly head: StepCapture | undefined;
}

export interface ChangedElementsInput {
  readonly blocks: ReadonlyArray<ChangeBlock>;
  readonly links: ReadonlyArray<HunkLink>;
  readonly steps: ReadonlyArray<StepPair>;
  readonly indexOf: (capture: StepCapture) => StepElementIndex | undefined;
  readonly sizeOf: (ref: VisualBlobRef) => ImageSize | undefined;
  readonly headSurfaces: ReadonlyArray<PrimitiveSurface>;
  readonly baseSurfaces: ReadonlyArray<PrimitiveSurface>;
}

export interface StateDraft {
  readonly state: VisualStateName;
  readonly base: VisualCrop | null;
  readonly head: VisualCrop | null;
  readonly missing: ElementStateMissing | null;
}

export interface ChangedElementDraft {
  readonly element: Omit<ChangedElement, "states" | "sameStates">;
  readonly states: ReadonlyArray<StateDraft>;
}

interface Group {
  readonly key: string;
  readonly hunkIds: Set<HunkId>;
  readonly eids: Set<string>;
  readonly records: ElementRecord[];
  source: SourceSpan;
  baseSource: SourceSpan | null;
}

const spanKey = (span: SourceSpan) => `${span.file}:${span.startLine}:${span.col}`;

const sameSpan = (a: SourceSpan, b: SourceSpan) =>
  a.file === b.file && a.startLine === b.startLine && a.col === b.col;

const spanIn = (element: ElementRecord, file: string): SourceSpan | null => {
  if (element.source?.file === file) return element.source;
  return element.calls.find((call) => call.file === file) ?? element.source;
};

const stateOf = (capture: StepCapture): VisualStateName =>
  capture.state ?? (capture.colorScheme === "dark" ? "dark" : "default");

const routeOf = (url: string) => url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "") || "/";

const compactName = (name: string) =>
  name.length > MAX_NAME_LENGTH ? `${name.slice(0, MAX_NAME_LENGTH - 1)}…` : name;

/** Instances close together crop as one band; scattered ones crop to the first. */
const cropRectOf = (rects: ReadonlyArray<VisualRect>): VisualRect | null => {
  const union = unionRect(rects);
  if (union === null) return null;
  const covered = rects.reduce((sum, rect) => sum + rect.w * rect.h, 0);
  if (union.w * union.h <= covered * BAND_AREA_FACTOR) return union;
  return [...rects].sort((a, b) => a.y - b.y || a.x - b.x)[0] ?? null;
};

export const collectChangedElements = (
  input: ChangedElementsInput,
): ReadonlyArray<ChangedElementDraft> => {
  const fileOf = new Map<HunkId, { head: string; base: string }>(
    input.blocks.map((block) => [block.hunkId, { head: block.file, base: block.baseFile }]),
  );
  const stepByKey = new Map(input.steps.map((step) => [`${step.journeyId}/${step.stepId}`, step]));
  const recordMaps = new Map<StepElementIndex, Map<string, ElementRecord>>();
  const recordOf = (link: HunkLink): ElementRecord | undefined => {
    const step = stepByKey.get(`${link.journeyId}/${link.stepId}`);
    const capture = link.side === "head" ? step?.head : step?.base;
    const index = capture === undefined ? undefined : input.indexOf(capture);
    if (index === undefined) return undefined;
    let map = recordMaps.get(index);
    if (map === undefined) {
      map = new Map(index.elements.map((element) => [element.eid, element]));
      recordMaps.set(index, map);
    }
    return map.get(link.eid);
  };

  const groups = new Map<string, Group>();
  const groupOfEid = new Map<string, Group>();
  const addTo = (group: Group, link: HunkLink, record: ElementRecord) => {
    group.hunkIds.add(link.hunkId);
    if (!group.eids.has(record.eid)) group.records.push(record);
    group.eids.add(record.eid);
    groupOfEid.set(record.eid, group);
  };
  const ordered = [...input.links].sort((a, b) =>
    a.side === b.side ? 0 : a.side === "head" ? -1 : 1,
  );
  for (const link of ordered) {
    const record = recordOf(link);
    const file = fileOf.get(link.hunkId);
    if (record === undefined || file === undefined) continue;
    const span = spanIn(record, link.side === "head" ? file.head : file.base);
    if (span === null) continue;
    const existing = groupOfEid.get(record.eid);
    if (existing !== undefined) {
      if (link.side === "base") existing.baseSource ??= span;
      addTo(existing, link, record);
      continue;
    }
    const key = `${link.side}:${spanKey(span)}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        key,
        hunkIds: new Set(),
        eids: new Set(),
        records: [],
        source: span,
        baseSource: link.side === "base" ? span : null,
      };
      groups.set(key, group);
    }
    addTo(group, link, record);
  }

  const rectsIn = (group: Group, step: StepPair, side: Side): ReadonlyArray<VisualRect> => {
    const seen = new Set<string>();
    const rects: VisualRect[] = [];
    for (const link of input.links) {
      if (link.side !== side || link.journeyId !== step.journeyId || link.stepId !== step.stepId)
        continue;
      if (!group.eids.has(link.eid) || seen.has(link.eid)) continue;
      seen.add(link.eid);
      rects.push(link.rect);
    }
    return rects;
  };

  const cropOf = (
    capture: StepCapture | undefined,
    rects: ReadonlyArray<VisualRect>,
  ): VisualCrop | null => {
    if (capture === undefined) return null;
    const size = input.sizeOf(capture.screenshot);
    const rect = cropRectOf(rects);
    if (size === undefined || rect === null) return null;
    const clipped = clipRect(rect, size);
    return clipped === null ? null : { screenshot: capture.screenshot, size, rect: clipped };
  };

  const surfaceCrop = (ref: VisualBlobRef): VisualCrop | null => {
    const size = input.sizeOf(ref);
    return size === undefined
      ? null
      : { screenshot: ref, size, rect: { x: 0, y: 0, w: size.width, h: size.height } };
  };

  return [...groups.values()].map((group): ChangedElementDraft => {
    const states = new Map<VisualStateName, StateDraft>();
    const appearanceByPage = new Map<string, ElementAppearance>();
    for (const step of input.steps) {
      const headRects = rectsIn(group, step, "head");
      const baseRects = rectsIn(group, step, "base");
      if (headRects.length === 0 && baseRects.length === 0) continue;
      const head = cropOf(step.head, headRects);
      const base = cropOf(step.base, baseRects);
      const capture = step.head ?? step.base;
      if (capture === undefined) continue;
      const state = stateOf(capture);
      const draft: StateDraft = {
        state,
        base,
        head,
        missing:
          head === null
            ? "head-not-rendered"
            : base !== null
              ? null
              : step.base === undefined
                ? "base-not-captured"
                : "base-not-rendered",
      };
      const previous = states.get(state);
      if (previous === undefined || (previous.missing !== null && draft.missing === null)) {
        states.set(state, draft);
      }

      const side: Side = headRects.length > 0 ? "head" : "base";
      const pageCapture = side === "head" ? step.head : step.base;
      const pageCrop = side === "head" ? head : base;
      if (pageCapture === undefined || pageCrop === null) continue;
      const size = pageCrop.size;
      const instances = (side === "head" ? headRects : baseRects).flatMap((rect) => {
        const clipped = clipRect(rect, size);
        return clipped === null ? [] : [clipped];
      });
      const pageUnion = unionRect(instances);
      if (pageUnion === null) continue;
      const page = `${routeOf(pageCapture.url)}@${pageCapture.viewport.width}x${pageCapture.viewport.height}`;
      const existing = appearanceByPage.get(page);
      if (existing !== undefined) {
        if (!existing.colorSchemes.includes(pageCapture.colorScheme)) {
          appearanceByPage.set(page, {
            ...existing,
            colorSchemes: [...existing.colorSchemes, pageCapture.colorScheme],
          });
        }
        continue;
      }
      appearanceByPage.set(page, {
        journeyId: step.journeyId,
        stepId: step.stepId,
        side,
        route: routeOf(pageCapture.url),
        viewport: pageCapture.viewport,
        colorSchemes: [pageCapture.colorScheme],
        crop: { screenshot: pageCapture.screenshot, size, rect: pageUnion },
        instances,
      });
    }

    const headSurface = input.headSurfaces.find((surface) =>
      sameSpan(surface.component, group.source),
    );
    const baseSurface =
      group.baseSource === null
        ? undefined
        : input.baseSurfaces.find((surface) =>
            sameSpan(surface.component, group.baseSource as SourceSpan),
          );
    const surfaceStates = new Set([
      ...(headSurface?.states.map((entry) => entry.state) ?? []),
      ...(baseSurface?.states.map((entry) => entry.state) ?? []),
    ]);
    for (const state of surfaceStates) {
      if (states.has(state)) continue;
      const headShot = headSurface?.states.find((entry) => entry.state === state);
      const baseShot = baseSurface?.states.find((entry) => entry.state === state);
      const head = headShot === undefined ? null : surfaceCrop(headShot.screenshot);
      const base = baseShot === undefined ? null : surfaceCrop(baseShot.screenshot);
      if (head === null && base === null) continue;
      states.set(state, {
        state,
        base,
        head,
        missing: head === null ? "head-not-rendered" : base === null ? "base-not-captured" : null,
      });
    }

    const names = [
      ...new Set(
        [...group.records]
          .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)
          .flatMap((record) =>
            record.name === null || record.name.trim() === "" ? [] : [compactName(record.name)],
          ),
      ),
    ].slice(0, MAX_NAMES);
    return {
      element: {
        elementId: group.key,
        tag: group.records[0]?.tag ?? "element",
        names,
        source: group.source,
        hunkIds: [...group.hunkIds],
        appearances: [...appearanceByPage.values()],
      },
      states: STATE_ORDER.flatMap((state) => {
        const draft = states.get(state);
        return draft === undefined ? [] : [draft];
      }),
    };
  });
};

const cropKey = (crop: VisualCrop | null) =>
  crop === null
    ? "-"
    : `${crop.screenshot}@${crop.rect.x},${crop.rect.y},${crop.rect.w},${crop.rect.h}`;

/** Identical before/after states collapse into `sameStates`; the rest merge when they show the same pictures. */
export const finalizeChangedElement = (
  draft: ChangedElementDraft,
  isSame: (state: StateDraft) => boolean,
): ChangedElement => {
  const sameStates: VisualStateName[] = [];
  const rows = new Map<string, ElementStateRow>();
  for (const state of draft.states) {
    if (state.base !== null && state.head !== null && isSame(state)) {
      sameStates.push(state.state);
      continue;
    }
    const key = `${cropKey(state.base)}|${cropKey(state.head)}|${state.missing ?? ""}`;
    const row = rows.get(key);
    rows.set(
      key,
      row === undefined
        ? { states: [state.state], base: state.base, head: state.head, missing: state.missing }
        : { ...row, states: [...row.states, state.state] },
    );
  }
  const states = [...rows.values()].sort(
    (a, b) => Number(a.missing !== null) - Number(b.missing !== null),
  );
  return { ...draft.element, states, sameStates };
};
