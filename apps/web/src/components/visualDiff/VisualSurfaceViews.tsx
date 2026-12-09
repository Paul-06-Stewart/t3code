import type { JourneyDiff, PrimitiveSurface, VisualBlobRef } from "@t3tools/contracts";
import { T } from "gt-react";

import { Badge } from "~/components/ui/badge";

import { groupAppearances, stepImages, surfaceRows, type SurfaceRow } from "./visualDiffModel";

type ResolveBlobUrl = (ref: VisualBlobRef) => string;

function StateCell(props: {
  readonly surface: PrimitiveSurface | null;
  readonly state: string;
  readonly resolveBlobUrl: ResolveBlobUrl;
}) {
  const entry = props.surface?.states.find((candidate) => candidate.state === props.state);
  return (
    <div className="flex min-h-12 items-center justify-center rounded-md border border-border/60 bg-muted/30 p-1">
      {entry === undefined ? (
        <span className="text-2xs text-muted-foreground">-</span>
      ) : (
        <img
          src={props.resolveBlobUrl(entry.screenshot)}
          alt={`${props.state}`}
          loading="lazy"
          decoding="async"
          className="max-h-32 max-w-full object-contain"
        />
      )}
    </div>
  );
}

function SurfaceRowView(props: {
  readonly row: SurfaceRow;
  readonly resolveBlobUrl: ResolveBlobUrl;
}) {
  const states = [
    ...new Set([
      ...props.row.after.states.map((entry) => entry.state),
      ...(props.row.before?.states.map((entry) => entry.state) ?? []),
    ]),
  ];
  return (
    <section
      data-testid="visual-surface"
      className="flex flex-col gap-2 rounded-lg border border-border/60 p-3"
    >
      <h4 className="truncate font-mono text-xs">
        {props.row.after.component.file}:{props.row.after.component.startLine}
      </h4>
      <div className="overflow-x-auto">
        <div
          className="grid items-center gap-2"
          style={{ gridTemplateColumns: `4rem repeat(${states.length}, minmax(6rem, 1fr))` }}
        >
          <span />
          {states.map((state) => (
            <span key={state} className="text-center text-2xs text-muted-foreground">
              {state}
            </span>
          ))}
          <span className="text-2xs text-muted-foreground">
            <T>Before</T>
          </span>
          {states.map((state) => (
            <StateCell
              key={`before-${state}`}
              surface={props.row.before}
              state={state}
              resolveBlobUrl={props.resolveBlobUrl}
            />
          ))}
          <span className="text-2xs text-muted-foreground">
            <T>After</T>
          </span>
          {states.map((state) => (
            <StateCell
              key={`after-${state}`}
              surface={props.row.after}
              state={state}
              resolveBlobUrl={props.resolveBlobUrl}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

export function VisualStatesView(props: {
  readonly surfaces: ReadonlyArray<PrimitiveSurface>;
  readonly resolveBlobUrl: ResolveBlobUrl;
}) {
  const rows = surfaceRows(props.surfaces);
  if (rows.length === 0) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        <T>No component states were captured for this change.</T>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {rows.map((row) => (
        <SurfaceRowView key={row.key} row={row} resolveBlobUrl={props.resolveBlobUrl} />
      ))}
    </div>
  );
}

export function VisualAppearancesView(props: {
  readonly surfaces: ReadonlyArray<PrimitiveSurface>;
  readonly journeys: ReadonlyArray<JourneyDiff>;
  readonly resolveBlobUrl: ResolveBlobUrl;
}) {
  const rows = surfaceRows(props.surfaces);
  if (rows.every((row) => row.after.appearances.length === 0)) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        <T>No appearances of the changed components were found in the captured journeys.</T>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {rows.map((row) => {
        const byJourney = groupAppearances(row.after.appearances);
        return (
          <section key={row.key} data-testid="visual-appearances" className="flex flex-col gap-2">
            <h4 className="truncate font-mono text-xs">
              {row.after.component.file}:{row.after.component.startLine}
            </h4>
            {[...byJourney].map(([journeyId, entries]) => {
              const journey = props.journeys.find((candidate) => candidate.journeyId === journeyId);
              return (
                <div key={journeyId} className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium">{journey?.title ?? journeyId}</span>
                  <ul className="flex flex-wrap gap-2">
                    {entries.map((entry) => {
                      const step = journey?.steps.find(
                        (candidate) => candidate.stepId === entry.stepId,
                      );
                      const head = step === undefined ? null : stepImages(step).head;
                      return (
                        <li
                          key={entry.stepId}
                          className="flex w-40 flex-col gap-1 rounded-md border border-border/60 p-1.5"
                        >
                          <div className="h-24 overflow-hidden rounded-sm bg-muted/40">
                            {head === null ? null : (
                              <img
                                src={props.resolveBlobUrl(head)}
                                alt={step?.title ?? entry.stepId}
                                loading="lazy"
                                decoding="async"
                                className="w-full object-cover object-top"
                              />
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-1 text-2xs">
                            <span className="truncate">{step?.title ?? entry.stepId}</span>
                            <Badge variant="outline" size="sm">
                              {entry.eids.length}
                            </Badge>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
