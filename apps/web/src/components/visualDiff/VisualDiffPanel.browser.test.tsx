import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { VisualDiffPanel } from "./VisualDiffPanel";
import { useVisualDiffSelectionStore } from "./visualDiffSelectionStore";
import {
  fixtureBlobUrl,
  FIXTURE_HUNK_LOGIC,
  FIXTURE_REGION_EXPLAINED,
  FIXTURE_REGION_UNEXPLAINED,
  missingBundlesFixture,
  readyFixture,
} from "./visualDiffTestFixtures";

async function imagesLoaded(container: HTMLElement) {
  await expect
    .poll(() =>
      [...container.querySelectorAll("img")].every((img) => img.complete && img.naturalWidth > 0),
    )
    .toBe(true);
}

function clearSelection(): Disposable {
  useVisualDiffSelectionStore.getState().hoverRegion(null);
  return { [Symbol.dispose]: () => useVisualDiffSelectionStore.getState().hoverRegion(null) };
}

describe("VisualDiffPanel", () => {
  it("opens on the first affected journey's changed step and switches modes", async () => {
    using _selection = clearSelection();
    await using screen = await render(
      <VisualDiffPanel status={readyFixture} resolveBlobUrl={fixtureBlobUrl} />,
    );
    await expect
      .element(screen.getByRole("button", { name: /^Invite teammate/ }))
      .toHaveAttribute("aria-current", "true");
    await expect
      .element(screen.getByRole("button", { name: "Fill the form" }))
      .toHaveAttribute("aria-current", "step");
    await expect.element(screen.getByRole("img", { name: "Before" })).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Overlay" }));
    await expect.element(screen.getByRole("slider", { name: "Overlay blend" })).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Tint" }));
    await expect.element(screen.getByTestId("visual-box").first()).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "States" }));
    await expect.element(screen.getByTestId("visual-surface")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Where it appears" }));
    await expect.element(screen.getByTestId("visual-appearances")).toBeVisible();
  });

  it("highlights the linked element while a region is hovered", async () => {
    using _selection = clearSelection();
    await using screen = await render(
      <VisualDiffPanel status={readyFixture} resolveBlobUrl={fixtureBlobUrl} />,
    );
    await imagesLoaded(screen.container);
    expect(screen.container.querySelectorAll("[data-tone='link']")).toHaveLength(0);
    await userEvent.hover(
      screen.container.querySelector(`[data-region-id='${FIXTURE_REGION_EXPLAINED}']`)!,
    );
    await expect.poll(() => screen.container.querySelectorAll("[data-tone='link']").length).toBe(1);
    await userEvent.unhover(
      screen.container.querySelector(`[data-region-id='${FIXTURE_REGION_EXPLAINED}']`)!,
    );
    await expect.poll(() => screen.container.querySelectorAll("[data-tone='link']").length).toBe(0);
  });

  it("styles a region no hunk explains as unexplained", async () => {
    using _selection = clearSelection();
    await using screen = await render(
      <VisualDiffPanel status={readyFixture} resolveBlobUrl={fixtureBlobUrl} />,
    );
    const row = screen.container.querySelector(`[data-region-id='${FIXTURE_REGION_UNEXPLAINED}']`);
    expect(row?.getAttribute("data-unexplained")).toBe("true");
    await expect.element(screen.getByText("Unexplained").first()).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Tint" }));
    await imagesLoaded(screen.container);
    await expect
      .poll(() => screen.container.querySelectorAll("[data-tone='unexplained']").length)
      .toBe(1);
  });

  it("lists the screens a logic hunk reaches and opens one", async () => {
    using _selection = clearSelection();
    await using screen = await render(
      <VisualDiffPanel status={readyFixture} resolveBlobUrl={fixtureBlobUrl} />,
    );
    const row = screen.getByTestId("backend-impact-row");
    await expect.element(row.getByText("users.nickname")).toBeVisible();
    await expect.element(row.getByText("Affects 1 screen")).toBeVisible();
    await expect.element(row.getByText("could reach 1 more")).toBeVisible();
    await userEvent.hover(row);
    expect(useVisualDiffSelectionStore.getState().hoveredHunkIds).toEqual([FIXTURE_HUNK_LOGIC]);
    await userEvent.click(row.getByRole("button", { name: /Open profile/ }));
    await expect
      .element(screen.getByRole("button", { name: "Open profile" }).first())
      .toHaveAttribute("aria-current", "step");
  });

  it("collapses logic hunks that show on no screen, one line each with the reason", async () => {
    await using screen = await render(
      <VisualDiffPanel status={readyFixture} resolveBlobUrl={fixtureBlobUrl} />,
    );
    const toggle = screen.getByRole("button", { name: "1 logic change shows on no screen" });
    await expect.element(toggle).toBeVisible();
    await expect.element(screen.getByTestId("unlinked-impact-row")).not.toBeInTheDocument();
    await userEvent.click(toggle);
    const row = screen.getByTestId("unlinked-impact-row");
    await expect.element(row.getByText("sendWelcome.body")).toBeVisible();
    await expect.element(row.getByText("server side effect, never shown")).toBeVisible();
  });

  it("shows the capture command when bundles are missing", async () => {
    await using screen = await render(
      <VisualDiffPanel status={missingBundlesFixture} resolveBlobUrl={fixtureBlobUrl} />,
    );
    await expect.element(screen.getByText("t3-visual capture --sha HEAD")).toBeVisible();
  });
});
