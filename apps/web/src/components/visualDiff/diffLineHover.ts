import type { ImageSide } from "./visualDiffModel";

export interface HoveredDiffLine {
  readonly file: string;
  readonly sides: ReadonlyArray<ImageSide>;
  readonly line: number;
}

/**
 * Reads the file, side and line under a pointer in an @pierre/diffs viewer. Lines live in shadow
 * roots, so the event's composed path is the only way to reach them.
 */
export function readHoveredDiffLine(event: Event): HoveredDiffLine | null {
  const path = event.composedPath();
  const lineNode = path.find(
    (node): node is HTMLElement => node instanceof HTMLElement && node.hasAttribute("data-line"),
  );
  if (lineNode === undefined) return null;
  const line = Number(lineNode.getAttribute("data-line"));
  if (!Number.isInteger(line)) return null;
  const root = path.find((node): node is ShadowRoot => node instanceof ShadowRoot);
  const file = root?.querySelector("[data-title]")?.textContent;
  if (!file) return null;
  const type = lineNode.getAttribute("data-line-type") ?? "";
  const sides: ReadonlyArray<ImageSide> = type.includes("deletion")
    ? ["base"]
    : type.includes("addition")
      ? ["head"]
      : ["head", "base"];
  return { file, sides, line };
}
