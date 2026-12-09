import type {
  ChangedRegion,
  JourneyDiff,
  StepDiff,
  VisualBlobRef,
  VisualDiffResult,
  VisualDiffStatus,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Toggle } from "~/components/ui/toggle";
import { ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";

import { VisualRegionList } from "./VisualRegionList";
import { VisualAppearancesView, VisualStatesView } from "./VisualSurfaceViews";
import { VisualStepImage, type ImageBox } from "./VisualStepImage";
import { useVisualDiffSelectionStore } from "./visualDiffSelectionStore";
import {
  groupJourneys,
  journeyStatus,
  firstInterestingStep,
  highlightedLinks,
  linkedSelection,
  orderJourneys,
  regionRect,
  stepImages,
  stepRegions,
  type ImageSide,
  type VisualDiffMode,
} from "./visualDiffModel";

type ResolveBlobUrl = (ref: VisualBlobRef) => string;

const STEP_DOT_CLASS: Record<StepDiff["_tag"], string> = {
  Unchanged: "bg-muted-foreground/40",
  Changed: "bg-warning",
  Added: "bg-success",
  Removed: "bg-destructive",
  MissingEvidence: "border border-dashed border-muted-foreground bg-transparent",
  Incomparable: "border border-info bg-transparent",
};

function MissingBundlesState(props: {
  readonly status: Extract<VisualDiffStatus, { _tag: "MissingBundles" }>;
}) {
  const { base, head, captureCommand } = props.status;
  return (
    <div
      data-testid="visual-missing-bundles"
      className="flex flex-col gap-3 p-6 text-sm"
      role="status"
    >
      <h3 className="text-base font-medium">
        <T>No visual evidence yet</T>
      </h3>
      <p className="text-muted-foreground">
        {base && head ? (
          <T>Neither the base nor the head commit has captured screenshots.</T>
        ) : base ? (
          <T>The base commit has no captured screenshots.</T>
        ) : (
          <T>The head commit has no captured screenshots.</T>
        )}
      </p>
      {captureCommand === null ? null : (
        <>
          <p className="text-muted-foreground">
            <T>Run this in the repository, then reopen this tab:</T>
          </p>
          <pre className="overflow-x-auto rounded-md border border-border/60 bg-muted/40 p-2 font-mono text-xs">
            {captureCommand}
          </pre>
        </>
      )}
    </div>
  );
}

function JourneyRail(props: {
  readonly journeys: ReadonlyArray<JourneyDiff>;
  readonly journey: JourneyDiff | undefined;
  readonly step: StepDiff | undefined;
  readonly onSelectJourney: (journey: JourneyDiff) => void;
  readonly onSelectStep: (step: StepDiff) => void;
}) {
  const gt = useGT();
  const groups = groupJourneys(props.journeys);
  const list = (journeys: ReadonlyArray<JourneyDiff>) => (
    <ul className="flex flex-col gap-0.5">
      {journeys.map((journey) => {
        const selected = journey.journeyId === props.journey?.journeyId;
        const status = journeyStatus(journey);
        return (
          <li key={journey.journeyId}>
            <button
              type="button"
              aria-current={selected ? "true" : undefined}
              data-affected={journey.affected ? "true" : "false"}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent",
                selected && "bg-accent font-medium",
                status._tag !== "Changed" && "text-muted-foreground",
              )}
              onClick={() => props.onSelectJourney(journey)}
            >
              <span className="min-w-0 flex-1 truncate">{journey.title}</span>
              {status._tag === "Changed" ? (
                <Badge variant="warning" size="sm">
                  {status.steps}
                </Badge>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
  const folded = (
    journeys: ReadonlyArray<JourneyDiff>,
    label: string,
    group: "same" | "not-compared",
  ) =>
    journeys.length === 0 ? null : (
      <details
        data-journey-group={group}
        open={journeys.some((journey) => journey.journeyId === props.journey?.journeyId)}
      >
        <summary className="cursor-pointer px-2 py-1 text-3xs text-muted-foreground">
          {label}
        </summary>
        {list(journeys)}
      </details>
    );
  return (
    <nav
      aria-label={gt`Journeys`}
      className="flex w-56 shrink-0 flex-col gap-3 overflow-y-auto border-r border-border/60 p-2"
    >
      {groups.Changed.length === 0 ? (
        <p className="px-2 text-xs text-muted-foreground">
          <T>No visible changes</T>
        </p>
      ) : (
        list(groups.Changed)
      )}
      {folded(groups.Same, gt`Same (${{ count: groups.Same.length }})`, "same")}
      {folded(
        groups.NotCompared,
        gt`Not compared (${{ count: groups.NotCompared.length }})`,
        "not-compared",
      )}
      {props.journey === undefined ? null : (
        <ol aria-label={gt`Steps`} className="flex flex-col border-t border-border/60 pt-2">
          {props.journey.steps.map((step) => {
            const selected = step.stepId === props.step?.stepId;
            return (
              <li key={step.stepId}>
                <button
                  type="button"
                  aria-current={selected ? "step" : undefined}
                  data-step-tag={step._tag}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-accent",
                    selected && "bg-accent font-medium",
                  )}
                  onClick={() => props.onSelectStep(step)}
                >
                  <span className={cn("size-2 shrink-0 rounded-full", STEP_DOT_CLASS[step._tag])} />
                  <span className="min-w-0 flex-1 truncate">{step.title}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </nav>
  );
}

function regionBoxes(
  regions: ReadonlyArray<ChangedRegion>,
  side: ImageSide,
  hoveredRegionId: string | null,
  hoveredHunkIds: ReadonlyArray<string>,
): ReadonlyArray<ImageBox> {
  return regions.flatMap((region) => {
    const rect = regionRect(region, side);
    if (rect === null) return [];
    return [
      {
        key: region.regionId,
        rect,
        tone: region.hunkIds.length === 0 ? "unexplained" : region.kind,
        active:
          hoveredRegionId === region.regionId ||
          region.hunkIds.some((hunkId) => hoveredHunkIds.includes(hunkId)),
        regionId: region.regionId,
      } satisfies ImageBox,
    ];
  });
}

function StepViewer(props: {
  readonly result: VisualDiffResult;
  readonly journey: JourneyDiff;
  readonly step: StepDiff;
  readonly mode: "side-by-side" | "overlay" | "tint";
  readonly resolveBlobUrl: ResolveBlobUrl;
}) {
  const gt = useGT();
  const hoveredHunkIds = useVisualDiffSelectionStore((state) => state.hoveredHunkIds);
  const hoveredRegionId = useVisualDiffSelectionStore((state) => state.hoveredRegionId);
  const hoverRegion = useVisualDiffSelectionStore((state) => state.hoverRegion);
  const [overlayShare, setOverlayShare] = useState(50);
  const [tintSide, setTintSide] = useState<ImageSide>("head");
  const { step, journey, result } = props;
  const images = stepImages(step);
  const regions = stepRegions(step);
  const hovered = highlightedLinks(result.links, hoveredHunkIds);
  const linkBoxes = (side: ImageSide): ReadonlyArray<ImageBox> =>
    hovered
      .filter(
        (link) =>
          link.side === side && link.journeyId === journey.journeyId && link.stepId === step.stepId,
      )
      .map((link) => ({
        key: `${link.hunkId}:${link.eid}`,
        rect: link.rect,
        tone: "link" as const,
        active: true,
      }));
  const onBoxHover = (regionId: string | null) =>
    hoverRegion(regions.find((region) => region.regionId === regionId) ?? null);

  if (step._tag === "MissingEvidence") {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {step.side === "base" ? (
          <T>This step has no screenshot on the base commit.</T>
        ) : (
          <T>This step has no screenshot on the head commit.</T>
        )}
      </p>
    );
  }
  if (step._tag === "Incomparable") {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        <T>This step cannot be compared:</T> {step.reason}
      </p>
    );
  }

  const imageFor = (side: ImageSide, label: string, boxes: ReadonlyArray<ImageBox>) => {
    const ref = images[side];
    return ref === null ? (
      <p className="rounded-md border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
        {side === "base" ? <T>Not present before</T> : <T>Not present after</T>}
      </p>
    ) : (
      <VisualStepImage
        src={props.resolveBlobUrl(ref)}
        alt={label}
        boxes={boxes}
        onBoxHover={onBoxHover}
        className="rounded-md border border-border/60"
      />
    );
  };

  if (props.mode === "side-by-side") {
    return (
      <div className="grid grid-cols-2 gap-3">
        <figure className="flex min-w-0 flex-col gap-1">
          <figcaption className="text-xs text-muted-foreground">
            <T>Before</T>
          </figcaption>
          {imageFor("base", gt`Before`, linkBoxes("base"))}
        </figure>
        <figure className="flex min-w-0 flex-col gap-1">
          <figcaption className="text-xs text-muted-foreground">
            <T>After</T>
          </figcaption>
          {imageFor("head", gt`After`, linkBoxes("head"))}
        </figure>
      </div>
    );
  }

  if (props.mode === "overlay") {
    return (
      <div className="flex flex-col gap-2">
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <T>Before</T>
          <input
            type="range"
            min={0}
            max={100}
            value={overlayShare}
            aria-label={gt`Overlay blend`}
            className="w-48"
            onChange={(event) => setOverlayShare(Number(event.currentTarget.value))}
          />
          <T>After</T>
        </label>
        <div className="relative w-fit max-w-full">
          {images.base === null ? null : (
            <img
              src={props.resolveBlobUrl(images.base)}
              alt={gt`Before`}
              loading="lazy"
              decoding="async"
              className="block h-auto max-w-full rounded-md border border-border/60"
            />
          )}
          {images.head === null ? null : (
            <div
              data-testid="visual-overlay-top"
              className={cn("max-w-full", images.base === null ? "relative" : "absolute inset-0")}
              style={{ opacity: overlayShare / 100 }}
            >
              <VisualStepImage
                src={props.resolveBlobUrl(images.head)}
                alt={gt`After`}
                boxes={linkBoxes("head")}
                className="block"
              />
            </div>
          )}
        </div>
      </div>
    );
  }

  const boxes = [
    ...regionBoxes(regions, tintSide, hoveredRegionId, hoveredHunkIds),
    ...linkBoxes(tintSide),
  ];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <ToggleGroup
          aria-label={gt`Tint over`}
          variant="segmented"
          value={[tintSide]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "base" || value === "head") setTintSide(value);
          }}
        >
          <Toggle value="head">
            <T>After</T>
          </Toggle>
          <Toggle value="base">
            <T>Before</T>
          </Toggle>
        </ToggleGroup>
        <ul className="flex items-center gap-3 text-2xs text-muted-foreground">
          <li className="flex items-center gap-1">
            <span className="size-2.5 border border-success bg-success/30" />
            <T>Added</T>
          </li>
          <li className="flex items-center gap-1">
            <span className="size-2.5 border border-destructive bg-destructive/30" />
            <T>Removed</T>
          </li>
          <li className="flex items-center gap-1">
            <span className="size-2.5 border border-dashed border-warning" />
            <T>Changed</T>
          </li>
          <li className="flex items-center gap-1">
            <span className="size-2.5 border border-dotted border-info bg-info/20" />
            <T>Unexplained</T>
          </li>
        </ul>
      </div>
      {imageFor(tintSide, tintSide === "head" ? gt`After` : gt`Before`, boxes)}
    </div>
  );
}

function ReadyPanel(props: {
  readonly result: VisualDiffResult;
  readonly resolveBlobUrl: ResolveBlobUrl;
}) {
  const gt = useGT();
  const { result } = props;
  const journeys = orderJourneys(result.journeys);
  const [mode, setMode] = useState<VisualDiffMode>("side-by-side");
  const [journeyId, setJourneyId] = useState<string | null>(null);
  const [stepId, setStepId] = useState<string | null>(null);
  const hoveredHunkIds = useVisualDiffSelectionStore((state) => state.hoveredHunkIds);
  const hoveredRegionId = useVisualDiffSelectionStore((state) => state.hoveredRegionId);
  const hoverRegion = useVisualDiffSelectionStore((state) => state.hoverRegion);
  const journey = journeys.find((entry) => entry.journeyId === journeyId) ?? journeys[0];
  const step =
    journey?.steps.find((entry) => entry.stepId === stepId) ??
    (journey === undefined ? undefined : firstInterestingStep(journey));
  const regions = step === undefined ? [] : stepRegions(step);
  const linked = linkedSelection(result, hoveredHunkIds);

  if (journey === undefined || step === undefined) {
    return (
      <p className="p-6 text-sm text-muted-foreground">
        <T>No journeys were captured for this change.</T>
      </p>
    );
  }
  const stepMode = mode === "side-by-side" || mode === "overlay" || mode === "tint";
  return (
    <div className="flex h-full min-h-0">
      <JourneyRail
        journeys={journeys}
        journey={journey}
        step={step}
        onSelectJourney={(next) => {
          setJourneyId(next.journeyId);
          setStepId(null);
        }}
        onSelectStep={(next) => setStepId(next.stepId)}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <div className="flex flex-wrap items-center gap-3">
          <ToggleGroup
            aria-label={gt`Comparison mode`}
            variant="segmented"
            value={[mode]}
            onValueChange={(next) => {
              const value = next[0];
              if (
                value === "side-by-side" ||
                value === "overlay" ||
                value === "tint" ||
                value === "states" ||
                value === "appears"
              ) {
                setMode(value);
              }
            }}
          >
            <Toggle value="side-by-side">
              <T>Side by side</T>
            </Toggle>
            <Toggle value="overlay">
              <T>Overlay</T>
            </Toggle>
            <Toggle value="tint">
              <T>Tint</T>
            </Toggle>
            <Toggle value="states">
              <T>States</T>
            </Toggle>
            <Toggle value="appears">
              <T>Where it appears</T>
            </Toggle>
          </ToggleGroup>
        </div>
        <p
          role="status"
          data-testid="visual-linked-selection"
          className={cn(
            "h-4 truncate text-xs leading-4 text-info-foreground",
            linked === null && "invisible",
          )}
        >
          {linked === null ? null : linked.title === null ? (
            <T>
              Linked: <Var>{linked.location}</Var>
            </T>
          ) : (
            <T>
              Linked: <Var>{linked.title}</Var> at <Var>{linked.location}</Var>
            </T>
          )}
        </p>
        {stepMode ? (
          <div className="flex flex-col gap-4">
            <StepViewer
              result={result}
              journey={journey}
              step={step}
              mode={mode}
              resolveBlobUrl={props.resolveBlobUrl}
            />
            <section className="flex flex-col gap-2">
              <h3 className="text-xs font-medium">
                <T>Changed regions</T>
              </h3>
              <VisualRegionList
                regions={regions}
                hoveredRegionId={hoveredRegionId}
                hoveredHunkIds={hoveredHunkIds}
                onHover={hoverRegion}
              />
            </section>
          </div>
        ) : mode === "states" ? (
          <VisualStatesView elements={result.elements} resolveBlobUrl={props.resolveBlobUrl} />
        ) : (
          <VisualAppearancesView
            elements={result.elements}
            resolveBlobUrl={props.resolveBlobUrl}
            onOpenStep={(nextJourneyId, nextStepId) => {
              setJourneyId(nextJourneyId);
              setStepId(nextStepId);
              setMode("side-by-side");
            }}
          />
        )}
      </div>
    </div>
  );
}

export function VisualDiffPanel(props: {
  readonly status: VisualDiffStatus;
  readonly resolveBlobUrl: ResolveBlobUrl;
}) {
  return props.status._tag === "MissingBundles" ? (
    <MissingBundlesState status={props.status} />
  ) : (
    <ReadyPanel result={props.status.result} resolveBlobUrl={props.resolveBlobUrl} />
  );
}
