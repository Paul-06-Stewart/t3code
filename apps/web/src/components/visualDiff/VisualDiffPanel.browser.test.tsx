import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { VisualDiffPanel } from "./VisualDiffPanel";
import { useVisualDiffSelectionStore } from "./visualDiffSelectionStore";
import {
  fixtureBlobUrl,
  FIXTURE_HUNK_EXPLAINED,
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
    await expect.element(screen.getByTestId("visual-element-states")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Where it appears" }));
    await expect.element(screen.getByTestId("visual-appearances")).toBeVisible();
  });

  it("folds journeys with no visible change out of the list", async () => {
    using _selection = clearSelection();
    await using screen = await render(
      <VisualDiffPanel status={readyFixture} resolveBlobUrl={fixtureBlobUrl} />,
    );
    const profile = screen.getByRole("button", { name: "Profile" });
    await expect.element(screen.getByRole("button", { name: /^Invite teammate/ })).toBeVisible();
    expect(profile.query()).toBeNull();
    await userEvent.click(screen.getByText("Same (1)"));
    await expect.element(profile).toBeVisible();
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

  it("keeps every box on the screenshot when the panel is wider than the image", async () => {
    using _selection = clearSelection();
    await using screen = await render(
      <div style={{ width: 1400 }}>
        <VisualDiffPanel status={readyFixture} resolveBlobUrl={fixtureBlobUrl} />
      </div>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Tint" }));
    useVisualDiffSelectionStore.getState().hoverHunk(FIXTURE_HUNK_EXPLAINED);
    await imagesLoaded(screen.container);
    await expect
      .poll(() => screen.container.querySelectorAll("[data-testid='visual-box']").length)
      .toBe(3);
    const image = screen.getByRole("img", { name: "After" }).element().getBoundingClientRect();
    expect(image.width).toBeLessThan(1000);
    for (const box of screen.container.querySelectorAll("[data-testid='visual-box']")) {
      const rect = box.getBoundingClientRect();
      expect(rect.left).toBeGreaterThanOrEqual(image.left - 0.5);
      expect(rect.top).toBeGreaterThanOrEqual(image.top - 0.5);
      expect(rect.right).toBeLessThanOrEqual(image.right + 0.5);
      expect(rect.bottom).toBeLessThanOrEqual(image.bottom + 0.5);
    }
  });

  it("names the element and line a hovered hunk links to", async () => {
    using _selection = clearSelection();
    await using screen = await render(
      <VisualDiffPanel status={readyFixture} resolveBlobUrl={fixtureBlobUrl} />,
    );
    useVisualDiffSelectionStore.getState().hoverHunk(FIXTURE_HUNK_EXPLAINED);
    await expect
      .poll(() => screen.getByTestId("visual-linked-selection").element().textContent)
      .toContain('Linked: <select> "Role" at RoleSelect.tsx:10');
  });

  it("shows one row per differing state and collapses identical ones", async () => {
    using _selection = clearSelection();
    await using screen = await render(
      <VisualDiffPanel status={readyFixture} resolveBlobUrl={fixtureBlobUrl} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "States" }));
    const rows = screen.getByTestId("visual-state-row");
    await expect.poll(() => rows.first().element().textContent).toContain("default");
    await expect.poll(() => rows.nth(1).element().textContent).toContain("hover, focus");
    await expect
      .poll(() => rows.nth(1).element().textContent)
      .toContain("Not captured before this change");
    await expect
      .poll(() => screen.getByTestId("visual-same-states").element().textContent)
      .toContain("Same before and after in 1 state: dark");
  });

  it("opens the step behind a Where it appears card in Side by side", async () => {
    using _selection = clearSelection();
    await using screen = await render(
      <VisualDiffPanel status={readyFixture} resolveBlobUrl={fixtureBlobUrl} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Open invite dialog" }));
    await userEvent.click(screen.getByRole("button", { name: "Where it appears" }));
    const card = screen.getByTestId("visual-appearance-card");
    await expect.poll(() => card.element().textContent).toContain("/invite");
    await expect
      .poll(() => card.element().textContent)
      .toContain("400 by 300 pixels, light and dark");
    await expect.poll(() => card.element().textContent).toContain("Appears 2 times on this page");
    await userEvent.click(card);
    await expect
      .element(screen.getByRole("button", { name: "Side by side" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(screen.getByRole("button", { name: "Fill the form" }))
      .toHaveAttribute("aria-current", "step");
  });

  it("shows the capture command when bundles are missing", async () => {
    await using screen = await render(
      <VisualDiffPanel status={missingBundlesFixture} resolveBlobUrl={fixtureBlobUrl} />,
    );
    await expect.element(screen.getByText("t3-visual capture --sha HEAD")).toBeVisible();
  });
});
