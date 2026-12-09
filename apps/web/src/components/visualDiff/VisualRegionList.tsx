import type { ChangedRegion, VisualCaption } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { Badge } from "~/components/ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

function CaptionLines(props: { readonly captions: ReadonlyArray<VisualCaption> }) {
  return (
    <div className="flex max-w-72 flex-col gap-1.5">
      {props.captions.map((caption) => (
        <div key={caption.commit} className="flex flex-col gap-0.5">
          <span className="font-medium">{caption.ui ?? caption.subject}</span>
          {caption.why === null ? null : (
            <span className="text-muted-foreground">
              <T>Why:</T> {caption.why}
            </span>
          )}
          {caption.surface === null ? null : (
            <span className="font-mono text-muted-foreground">{caption.surface}</span>
          )}
        </div>
      ))}
    </div>
  );
}

function formatShare(share: number): string {
  const percent = share * 100;
  return `${percent < 0.1 ? "<0.1" : percent.toFixed(percent < 10 ? 1 : 0)}%`;
}

export function VisualRegionList(props: {
  readonly regions: ReadonlyArray<ChangedRegion>;
  readonly hoveredRegionId: string | null;
  readonly hoveredHunkIds: ReadonlyArray<string>;
  readonly onHover: (region: ChangedRegion | null) => void;
}) {
  const gt = useGT();
  if (props.regions.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>No changed regions in this step.</T>
      </p>
    );
  }
  return (
    <ol aria-label={gt`Changed regions`} className="flex flex-col gap-1">
      {props.regions.map((region, index) => {
        const unexplained = region.hunkIds.length === 0;
        const active =
          props.hoveredRegionId === region.regionId ||
          region.hunkIds.some((hunkId) => props.hoveredHunkIds.includes(hunkId));
        const row = (
          <li
            key={region.regionId}
            data-testid="visual-region-row"
            data-region-id={region.regionId}
            data-unexplained={unexplained ? "true" : "false"}
            data-active={active ? "true" : "false"}
            className={cn(
              "flex items-center gap-2 rounded-md border px-2 py-1.5 text-xs",
              unexplained ? "border-dotted border-info/70" : "border-border/60",
              active && "bg-accent",
            )}
            onPointerEnter={() => props.onHover(region)}
            onPointerLeave={() => props.onHover(null)}
          >
            <span className="w-4 shrink-0 text-right font-mono text-muted-foreground">
              {index + 1}
            </span>
            <span className="min-w-0 flex-1 truncate">
              {region.kind === "added" ? (
                <T>Added</T>
              ) : region.kind === "removed" ? (
                <T>Removed</T>
              ) : (
                <T>Changed</T>
              )}
            </span>
            {unexplained ? (
              <Badge variant="info" size="sm">
                <T>Unexplained</T>
              </Badge>
            ) : null}
            <span className="shrink-0 font-mono text-muted-foreground">
              {formatShare(region.pixelShare)}
            </span>
          </li>
        );
        return region.captions.length === 0 ? (
          row
        ) : (
          <Tooltip key={region.regionId}>
            <TooltipTrigger render={row} />
            <TooltipPopup>
              <CaptionLines captions={region.captions} />
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </ol>
  );
}
