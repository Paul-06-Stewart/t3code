import type { ChangedRegion, HunkId } from "@t3tools/contracts";
import { create } from "zustand";

interface VisualDiffSelectionState {
  readonly hoveredHunkIds: ReadonlyArray<HunkId>;
  readonly hoveredRegionId: string | null;
  readonly hoverHunk: (hunkId: HunkId | null) => void;
  readonly hoverRegion: (region: Pick<ChangedRegion, "regionId" | "hunkIds"> | null) => void;
}

const NO_HUNKS: ReadonlyArray<HunkId> = [];

/** Links a hovered code hunk and a hovered changed region, in either direction. */
export const useVisualDiffSelectionStore = create<VisualDiffSelectionState>((set) => ({
  hoveredHunkIds: NO_HUNKS,
  hoveredRegionId: null,
  hoverHunk: (hunkId) =>
    set((state) => {
      const next = hunkId === null ? NO_HUNKS : [hunkId];
      if (state.hoveredRegionId === null && state.hoveredHunkIds.join() === next.join()) {
        return state;
      }
      return { hoveredHunkIds: next, hoveredRegionId: null };
    }),
  hoverRegion: (region) =>
    set(
      region === null
        ? { hoveredHunkIds: NO_HUNKS, hoveredRegionId: null }
        : { hoveredHunkIds: region.hunkIds, hoveredRegionId: region.regionId },
    ),
}));
