import type { VisualBlobRef, VisualCrop, VisualRect } from "@t3tools/contracts";

import { cn } from "~/lib/utils";

import { cropFrame } from "./visualDiffModel";

const HIGHLIGHT_GAP = 3;

export function VisualCropImage(props: {
  readonly crop: VisualCrop;
  readonly resolveBlobUrl: (ref: VisualBlobRef) => string;
  readonly alt: string;
  readonly padding?: number;
  readonly maxZoom?: number;
  readonly highlights?: ReadonlyArray<VisualRect>;
  readonly className?: string;
}) {
  const frame = cropFrame(props.crop, props.padding ?? 0);
  const maxWidth = frame.w * (props.maxZoom ?? 4);
  return (
    <div
      data-testid="visual-crop"
      className={cn(
        "relative w-full overflow-hidden rounded-md border border-border/60 bg-muted/30",
        props.className,
      )}
      style={{ aspectRatio: `${frame.w} / ${frame.h}`, maxWidth: `${maxWidth}px` }}
    >
      <img
        src={props.resolveBlobUrl(props.crop.screenshot)}
        alt={props.alt}
        loading="lazy"
        decoding="async"
        draggable={false}
        className="absolute max-w-none"
        style={{
          width: `${(props.crop.size.width / frame.w) * 100}%`,
          left: `${(-frame.x / frame.w) * 100}%`,
          top: `${(-frame.y / frame.h) * 100}%`,
        }}
      />
      {(props.highlights ?? []).map((rect) => (
        <div
          key={`${rect.x},${rect.y},${rect.w},${rect.h}`}
          data-testid="visual-crop-highlight"
          className="pointer-events-none absolute rounded-sm border-2 border-info"
          style={{
            left: `${((rect.x - HIGHLIGHT_GAP - frame.x) / frame.w) * 100}%`,
            top: `${((rect.y - HIGHLIGHT_GAP - frame.y) / frame.h) * 100}%`,
            width: `${((rect.w + HIGHLIGHT_GAP * 2) / frame.w) * 100}%`,
            height: `${((rect.h + HIGHLIGHT_GAP * 2) / frame.h) * 100}%`,
          }}
        />
      ))}
    </div>
  );
}
