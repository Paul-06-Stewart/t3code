import type { VisualRect } from "@t3tools/contracts";
import { useState } from "react";

import { cn } from "~/lib/utils";

export type ImageBoxTone = "added" | "removed" | "changed" | "unexplained" | "link";

export interface ImageBox {
  readonly key: string;
  readonly rect: VisualRect;
  readonly tone: ImageBoxTone;
  readonly active: boolean;
  readonly regionId?: string;
}

const TONE_CLASS: Record<ImageBoxTone, string> = {
  added: "border-success bg-success/20",
  removed: "border-destructive bg-destructive/20",
  changed: "border-dashed border-warning bg-warning/10",
  unexplained: "border-dotted border-info bg-info/10",
  link: "border-info bg-info/20 ring-2 ring-info",
};

interface NaturalSize {
  readonly width: number;
  readonly height: number;
}

export function VisualStepImage(props: {
  readonly src: string;
  readonly alt: string;
  readonly boxes?: ReadonlyArray<ImageBox>;
  readonly onBoxHover?: (regionId: string | null) => void;
  readonly className?: string;
  readonly imageClassName?: string;
}) {
  const [size, setSize] = useState<NaturalSize | null>(null);
  return (
    <div className={cn("relative inline-block max-w-full", props.className)}>
      <img
        src={props.src}
        alt={props.alt}
        loading="lazy"
        decoding="async"
        draggable={false}
        className={cn("block h-auto max-w-full", props.imageClassName)}
        onLoad={(event) =>
          setSize({
            width: event.currentTarget.naturalWidth,
            height: event.currentTarget.naturalHeight,
          })
        }
      />
      {size === null || size.width === 0 || size.height === 0
        ? null
        : props.boxes?.map((box) => (
            <div
              key={box.key}
              data-testid="visual-box"
              data-tone={box.tone}
              data-active={box.active ? "true" : "false"}
              className={cn(
                "absolute border",
                TONE_CLASS[box.tone],
                box.active && "z-10 border-2 ring-2 ring-foreground/60",
                props.onBoxHover === undefined ? "pointer-events-none" : "cursor-pointer",
              )}
              style={{
                left: `${(box.rect.x / size.width) * 100}%`,
                top: `${(box.rect.y / size.height) * 100}%`,
                width: `${(box.rect.w / size.width) * 100}%`,
                height: `${(box.rect.h / size.height) * 100}%`,
              }}
              onPointerEnter={
                props.onBoxHover === undefined || box.regionId === undefined
                  ? undefined
                  : () => props.onBoxHover?.(box.regionId ?? null)
              }
              onPointerLeave={
                props.onBoxHover === undefined ? undefined : () => props.onBoxHover?.(null)
              }
            />
          ))}
    </div>
  );
}
