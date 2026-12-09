import type { BackendUnlinkedReason, HunkId } from "@t3tools/contracts";
import { part, plural, T, useGT, Var } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { cn } from "~/lib/utils";
import type { HunkImpact, ImpactScreen, UnlinkedImpact } from "./visualDiffModel";

function ImpactSummary(props: { readonly impact: HunkImpact }) {
  const gt = useGT();
  const { observed, screens } = props.impact;
  const unobserved = screens.length - observed;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Badge variant={observed === 0 ? "outline" : "info"} size="sm">
        {observed === 0
          ? gt`${plural(
              { count: screens.length },
              {
                one: part`Could affect ${{ count: screens.length }} screen`,
                other: part`Could affect ${{ count: screens.length }} screens`,
              },
            )}`
          : gt`${plural(
              { count: observed },
              {
                one: part`Affects ${{ count: observed }} screen`,
                other: part`Affects ${{ count: observed }} screens`,
              },
            )}`}
      </Badge>
      {observed === 0 || unobserved === 0 ? null : (
        <span className="text-muted-foreground">
          <T>
            could reach <Var>{unobserved}</Var> more
          </T>
        </span>
      )}
    </span>
  );
}

function ScreenName(props: { readonly screen: ImpactScreen }) {
  const { journeyTitle, stepTitle } = props.screen;
  return (
    <span className="min-w-0 truncate">
      {stepTitle.startsWith(journeyTitle) ? null : (
        <>
          {journeyTitle}
          <span className="text-muted-foreground"> / </span>
        </>
      )}
      {stepTitle}
    </span>
  );
}

function ImpactScreenNames(props: { readonly impact: HunkImpact }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {props.impact.screens.map((screen) => (
        <li
          key={`${screen.journeyId}/${screen.stepId}`}
          className={cn("flex items-center gap-1.5", !screen.observed && "text-muted-foreground")}
        >
          <ScreenName screen={screen} />
        </li>
      ))}
    </ul>
  );
}

export function BackendImpactList(props: {
  readonly impacts: ReadonlyArray<HunkImpact>;
  readonly hoveredHunkIds: ReadonlyArray<HunkId>;
  readonly onHover: (hunkId: HunkId | null) => void;
  readonly onOpen: (screen: ImpactScreen) => void;
}) {
  const gt = useGT();
  return (
    <ol aria-label={gt`Logic changes`} className="flex flex-col gap-1">
      {props.impacts.map((impact) => {
        const active = props.hoveredHunkIds.includes(impact.hunkId);
        return (
          <li
            key={impact.hunkId}
            data-testid="backend-impact-row"
            data-active={active ? "true" : "false"}
            className={cn(
              "flex flex-col gap-1.5 rounded-md border border-border/60 px-2 py-1.5 text-xs",
              active && "bg-accent",
            )}
            onPointerEnter={() => props.onHover(impact.hunkId)}
            onPointerLeave={() => props.onHover(null)}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono font-medium">{impact.symbol}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">
                {impact.file}
              </span>
              <ImpactSummary impact={impact} />
            </div>
            <ul className="flex flex-wrap gap-1">
              {impact.screens.map((screen) => (
                <li key={`${screen.journeyId}/${screen.stepId}`}>
                  <button
                    type="button"
                    aria-label={gt`Show ${{ journey: screen.journeyTitle }} / ${{ step: screen.stepTitle }}`}
                    data-observed={screen.observed ? "true" : "false"}
                    className={cn(
                      "flex max-w-64 items-center gap-1 rounded border px-1.5 py-0.5 hover:bg-accent",
                      screen.observed ? "border-border" : "border-dashed text-muted-foreground",
                    )}
                    onClick={() => props.onOpen(screen)}
                  >
                    <ScreenName screen={screen} />
                    {screen.elements === 0 ? null : (
                      <span className="shrink-0 font-mono text-muted-foreground">
                        {screen.elements}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}

export function HunkImpactCard(props: { readonly impact: HunkImpact }) {
  return (
    <div
      role="status"
      data-testid="hunk-impact-card"
      className="pointer-events-none absolute right-3 bottom-3 z-10 flex max-w-80 flex-col gap-1.5 rounded-md border bg-popover p-2 text-xs text-popover-foreground shadow-md"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono font-medium">{props.impact.symbol}</span>
        <ImpactSummary impact={props.impact} />
      </div>
      <ImpactScreenNames impact={props.impact} />
    </div>
  );
}

function UnlinkedReasonLabel(props: { readonly reason: BackendUnlinkedReason }) {
  switch (props.reason) {
    case "test-only":
      return <T>test only</T>;
    case "not-app-code":
      return <T>not app code</T>;
    case "no-endpoint-reached":
      return <T>no page or endpoint uses it</T>;
    case "no-step-calls-endpoint":
      return <T>no captured screen uses it</T>;
    case "reaches-shared-layout-only":
      return <T>reaches only a shared layout</T>;
    case "server-only-side-effect":
      return <T>server side effect, never shown</T>;
    case "no-element-shows-change":
      return <T>no captured element shows it</T>;
  }
}

export function UnlinkedImpactList(props: {
  readonly impacts: ReadonlyArray<UnlinkedImpact>;
  readonly onHover: (hunkId: HunkId | null) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const count = props.impacts.length;
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex items-center gap-1 text-muted-foreground text-xs hover:text-foreground">
        <ChevronRightIcon
          className={cn("size-3.5 transition-transform", open && "rotate-90")}
          aria-hidden
        />
        {gt`${plural(
          { count },
          {
            one: part`${{ count }} logic change shows on no screen`,
            other: part`${{ count }} logic changes show on no screen`,
          },
        )}`}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ol className="flex flex-col pt-1 ps-4.5 text-xs">
          {props.impacts.map((impact) => (
            <li
              key={impact.hunkId}
              data-testid="unlinked-impact-row"
              className="flex min-w-0 items-center gap-2"
              onPointerEnter={() => props.onHover(impact.hunkId)}
              onPointerLeave={() => props.onHover(null)}
            >
              {impact.symbol === impact.file ? null : (
                <span className="max-w-1/2 shrink-0 truncate font-mono">{impact.symbol}</span>
              )}
              <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">
                {impact.file}
              </span>
              <span className="shrink-0 text-muted-foreground">
                <UnlinkedReasonLabel reason={impact.reason} />
              </span>
            </li>
          ))}
        </ol>
      </CollapsiblePanel>
    </Collapsible>
  );
}
