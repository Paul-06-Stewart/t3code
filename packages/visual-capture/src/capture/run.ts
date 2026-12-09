import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { PNG } from "pngjs";
import type { Browser, BrowserContext, CDPSession, Page } from "playwright-core";
import { putBlob, type EvidenceStore } from "../bundle/store.ts";
import { collectInPage } from "./collect.ts";
import { encodeIndex, indexElements, spanKey, type IndexedElement, type Span } from "./elements.ts";

export type Viewport = readonly [number, number];
export type Scheme = "light" | "dark";

export interface CaptureRunOptions {
  readonly browser: Browser;
  readonly store: EvidenceStore;
  readonly baseUrl: string;
  readonly routes: ReadonlyArray<string>;
  readonly viewports: ReadonlyArray<Viewport>;
  readonly schemes: ReadonlyArray<Scheme>;
  readonly changedFiles: ReadonlySet<string>;
  readonly maxSurfaces: number;
  readonly log: (message: string) => void;
}

export interface StepOut {
  stepId: string;
  index: number;
  title: string;
  url: string;
  viewport: { width: number; height: number };
  colorScheme: Scheme;
  state: string | null;
  screenshot: string;
  pixelHash: string;
  aria: string | null;
  elements: string;
  fixedRects: Array<{ x: number; y: number; w: number; h: number }>;
  requests: Array<{
    method: string;
    path: string;
    operation: string | null;
    responseKeys: string[];
  }>;
}

export interface JourneyOut {
  journeyId: string;
  title: string;
  covers: string[];
  verdict: "pass" | "fail" | "error";
  steps: StepOut[];
}

interface SurfaceAcc {
  component: Span;
  states: Array<{
    state: string;
    screenshot: string;
    rect: { x: number; y: number; w: number; h: number };
  }>;
  appearances: Map<string, { journeyId: string; stepId: string; eids: string[] }>;
}

const FREEZE_CSS =
  "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
const PSEUDO_STATES = [
  ["hover", ["hover"]],
  ["focus", ["focus", "focus-visible"]],
  ["active", ["active"]],
] as const;

export const routeSlug = (route: string) =>
  route
    .replace(/^\//, "")
    .replace(/[^a-z0-9]+/gi, "_")
    .replace(/^_|_$/g, "") || "root";

const pixelHash = (png: Buffer) =>
  NodeCrypto.createHash("sha256").update(PNG.sync.read(png).data).digest("hex");

export async function runCapture(
  options: CaptureRunOptions,
): Promise<{ journeys: JourneyOut[]; surfaces: unknown[] }> {
  const { browser, store, baseUrl, log } = options;
  const surfaces = new Map<string, SurfaceAcc>();
  const journeys: JourneyOut[] = [];

  for (const route of options.routes) {
    const journeyId = routeSlug(route);
    const journey: JourneyOut = {
      journeyId,
      title: route,
      covers: [route],
      verdict: "pass",
      steps: [],
    };
    journeys.push(journey);
    const warm = await fetch(baseUrl + route).catch(() => null);
    await warm?.text().catch(() => "");
    if (!warm || warm.status >= 400) {
      log(`WARN ${route} -> ${warm ? warm.status : "unreachable"}`);
      journey.verdict = warm ? "fail" : "error";
    }
    for (const [width, height] of options.viewports) {
      const t0 = Date.now();
      const stepsBefore = journey.steps.length;
      for (let attempt = 1; attempt <= 2; attempt++) {
        journey.steps.length = stepsBefore;
        let ctx: BrowserContext | null = null;
        try {
          ctx = await browser.newContext({
            viewport: { width, height },
            deviceScaleFactor: 1,
            reducedMotion: "reduce",
            colorScheme: "light",
          });
          const page = await ctx.newPage();
          const requests = trackRequests(page);
          const resp = await page.goto(baseUrl + route, {
            waitUntil: "networkidle",
            timeout: 180_000,
          });
          if (resp && resp.status() >= 400 && journey.verdict === "pass") journey.verdict = "fail";
          await page.addStyleTag({ content: FREEZE_CSS });
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(800);

          let cdp: CDPSession | null = null;
          for (const scheme of options.schemes) {
            if (scheme === "dark") {
              await page.emulateMedia({ colorScheme: "dark" });
              await page.waitForTimeout(300);
            }
            const shot = await page.screenshot({ fullPage: true });
            const raw = await page.evaluate(collectInPage);
            const elements = indexElements(raw.elements);
            const aria = await page
              .locator("body")
              .ariaSnapshot()
              .then(
                (yaml) => putBlob(store, Buffer.from(yaml)),
                () => null,
              );
            const stepId = `${width}x${height}-${scheme}`;
            journey.steps.push({
              stepId,
              index: journey.steps.length,
              title: `${route} ${width}x${height} ${scheme}`,
              url: baseUrl.replace(/:\d+$/, ":PORT") + route,
              viewport: { width, height },
              colorScheme: scheme,
              state: scheme === "dark" ? "dark" : width <= 480 ? "mobile" : null,
              screenshot: putBlob(store, shot),
              pixelHash: pixelHash(shot),
              aria,
              elements: putBlob(store, encodeIndex(elements)),
              fixedRects: raw.fixedRects,
              requests: await requests(),
            });

            const inChanged = elements.filter(
              (el) => el.source && options.changedFiles.has(el.source.file),
            );
            for (const el of inChanged) {
              const key = spanKey(el.source!);
              let surface = surfaces.get(key);
              if (!surface) {
                if (surfaces.size >= options.maxSurfaces) continue;
                surface = { component: el.source!, states: [], appearances: new Map() };
                surfaces.set(key, surface);
              }
              const appearance = surface.appearances.get(stepId + route) ?? {
                journeyId,
                stepId,
                eids: [],
              };
              appearance.eids.push(el.eid);
              surface.appearances.set(stepId + route, appearance);
            }
            const pending = [
              ...new Map(inChanged.map((el) => [spanKey(el.source!), el])).values(),
            ].filter((el) => {
              const surface = surfaces.get(spanKey(el.source!));
              return (
                surface &&
                !surface.states.some((s) => s.state === (scheme === "dark" ? "dark" : "default"))
              );
            });
            if (pending.length > 0) {
              cdp ??= await openCdp(ctx, page);
              for (const el of pending)
                await captureStates(
                  page,
                  cdp,
                  el,
                  scheme,
                  width,
                  surfaces.get(spanKey(el.source!))!,
                  store,
                );
            }
          }
          log(`  ${route} ${width}x${height}: ${Date.now() - t0}ms`);
          break;
        } catch (error) {
          log(
            `${attempt === 2 ? "ERROR" : "RETRY"} ${route} ${width}x${height}: ${error instanceof Error ? error.message : String(error)}`,
          );
          if (attempt === 2) journey.verdict = "error";
        } finally {
          await ctx?.close().catch(() => {});
        }
      }
    }
  }

  return {
    journeys,
    surfaces: [...surfaces.values()].map((s) => ({
      component: s.component,
      states: s.states,
      appearances: [...s.appearances.values()],
    })),
  };
}

const MAX_REQUESTS_PER_STEP = 50;
const UNTRACKED_PATH =
  /^\/(?:_next|__nextjs)|\.(?:svg|png|jpe?g|gif|webp|avif|ico|css|js|mjs|map|woff2?|ttf)$/i;

/** Records fetch and XHR requests, server actions included; each call returns those since the last. */
function trackRequests(page: Page): () => Promise<StepOut["requests"]> {
  let pending: Array<Promise<StepOut["requests"][number]>> = [];
  page.on("response", (response) => {
    const request = response.request();
    const type = request.resourceType();
    if (type !== "fetch" && type !== "xhr") return;
    const path = new URL(request.url()).pathname;
    if (UNTRACKED_PATH.test(path) || pending.length >= MAX_REQUESTS_PER_STEP) return;
    pending.push(
      (async () => {
        let responseKeys: string[] = [];
        try {
          if ((response.headers()["content-type"] ?? "").includes("json")) {
            const body: unknown = await response.json();
            const sample = Array.isArray(body) ? body[0] : body;
            if (sample && typeof sample === "object")
              responseKeys = Object.keys(sample).slice(0, 40);
          }
        } catch {}
        const action = request.headers()["next-action"];
        let operation: string | null = action ? `next-action:${action}` : null;
        try {
          const post = operation === null ? request.postData() : null;
          const parsed: unknown = post ? JSON.parse(post) : null;
          if (
            parsed &&
            typeof parsed === "object" &&
            "operationName" in parsed &&
            typeof parsed.operationName === "string"
          )
            operation = parsed.operationName;
        } catch {}
        return { method: request.method(), path, operation, responseKeys };
      })(),
    );
  });
  return async () => {
    const batch = pending;
    pending = [];
    return Promise.all(batch);
  };
}

async function openCdp(ctx: BrowserContext, page: Page): Promise<CDPSession> {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  return cdp;
}

async function captureStates(
  page: Page,
  cdp: CDPSession,
  el: IndexedElement,
  scheme: Scheme,
  width: number,
  surface: SurfaceAcc,
  store: EvidenceStore,
): Promise<void> {
  const selector = `[data-vd-eid="${el.index}"]`;
  const locator = page.locator(selector).first();
  const crop = async () =>
    putBlob(store, await locator.screenshot({ animations: "disabled", timeout: 5000 }));
  try {
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    if (!nodeId) return;
    if (scheme === "dark") {
      surface.states.push({ state: "dark", screenshot: await crop(), rect: el.rect });
      return;
    }
    const base = await crop();
    surface.states.push({ state: "default", screenshot: base, rect: el.rect });
    if (width <= 480) surface.states.push({ state: "mobile", screenshot: base, rect: el.rect });
    for (const [state, classes] of PSEUDO_STATES) {
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [...classes] });
      try {
        surface.states.push({ state, screenshot: await crop(), rect: el.rect });
      } finally {
        await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
      }
    }
  } catch {}
}

export function harnessDigest(files: ReadonlyArray<string>, extra: unknown): string {
  const hash = NodeCrypto.createHash("sha256");
  for (const file of files.toSorted())
    hash.update(NodePath.basename(file)).update(NodeFS.readFileSync(file));
  hash.update(JSON.stringify(extra));
  return hash.digest("hex");
}
