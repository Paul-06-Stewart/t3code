import type { Page } from "playwright-core";

export const FREEZE_CSS = [
  "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:0s!important;transition-delay:0s!important;scroll-behavior:auto!important;caret-color:transparent!important}",
  "marquee{display:none!important}",
  "nextjs-portal,vite-error-overlay{display:none!important}",
].join("");

const FREEZE_STYLE_ID = "vd-freeze";

/** Runs inside the page. Must not reference anything outside its own body. */
function freezeInPage(args: { css: string; id: string }): void {
  if (!document.getElementById(args.id)) {
    const style = document.createElement("style");
    style.id = args.id;
    style.textContent = args.css;
    document.documentElement.appendChild(style);
  }
  for (const animation of document.getAnimations()) {
    try {
      if (animation.effect?.getComputedTiming().iterations === Infinity) animation.cancel();
      else animation.finish();
    } catch {
      animation.cancel();
    }
  }
  for (const media of document.querySelectorAll("video,audio")) {
    const element = media as HTMLMediaElement;
    element.pause();
    element.autoplay = false;
    try {
      element.currentTime = 0;
    } catch {}
  }
  for (const marquee of document.querySelectorAll("marquee"))
    (marquee as unknown as { stop?: () => void }).stop?.();
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) active.blur();
}

/** Runs inside the page. Resolves once fonts, images and two animation frames are stable. */
async function settleInPage(): Promise<void> {
  await document.fonts.ready;
  await Promise.all(
    [...document.images].map((image) =>
      image.complete && image.naturalWidth > 0
        ? image.decode().catch(() => {})
        : new Promise<void>((resolve) => {
            image.addEventListener("load", () => resolve(), { once: true });
            image.addEventListener("error", () => resolve(), { once: true });
            setTimeout(resolve, 5000);
          }),
    ),
  );
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

/** Freezes motion and waits for fonts, images and layout so repeated captures of one commit match. */
export async function stabilize(page: Page): Promise<void> {
  await page.evaluate(freezeInPage, { css: FREEZE_CSS, id: FREEZE_STYLE_ID });
  await page.evaluate(settleInPage);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.evaluate(freezeInPage, { css: FREEZE_CSS, id: FREEZE_STYLE_ID });
  await page.evaluate(settleInPage);
}
