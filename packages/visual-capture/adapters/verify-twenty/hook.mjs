import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { collectInPage } from "../../src/capture/collect.ts";

const MAX_REQUESTS = 50;

/** Wraps launch -> newContext -> page so each step screenshot the harness takes also dumps the element index. */
export function hookBrowserType(browserType, sidecarDir) {
  NodeFS.mkdirSync(sidecarDir, { recursive: true });
  const launch = browserType.launch.bind(browserType);
  browserType.launch = async (...args) => {
    const browser = await launch(...args);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...contextArgs) => {
      const context = await newContext(...contextArgs);
      context.on("page", (page) => hookPage(page, sidecarDir));
      return context;
    };
    return browser;
  };
}

function trackRequests(page) {
  let pending = [];
  page.on("response", (response) => {
    const request = response.request();
    const type = request.resourceType();
    if ((type !== "fetch" && type !== "xhr") || pending.length >= MAX_REQUESTS) return;
    pending.push(
      (async () => {
        let operation = null;
        try {
          const parsed = JSON.parse(request.postData() ?? "null");
          if (typeof parsed?.operationName === "string") operation = parsed.operationName;
        } catch {}
        let responseKeys = [];
        try {
          if ((response.headers()["content-type"] ?? "").includes("json")) {
            const body = await response.json();
            const sample = body?.data ?? (Array.isArray(body) ? body[0] : body);
            if (sample && typeof sample === "object")
              responseKeys = Object.keys(sample).slice(0, 40);
          }
        } catch {}
        return {
          method: request.method(),
          path: new URL(request.url()).pathname,
          operation,
          responseKeys,
        };
      })(),
    );
  });
  return async () => {
    const settled = await Promise.all(pending);
    pending = [];
    return settled;
  };
}

function hookPage(page, sidecarDir) {
  const drainRequests = trackRequests(page);
  const screenshot = page.screenshot.bind(page);
  page.screenshot = async (options) => {
    const result = await screenshot(options);
    const file = options?.path;
    if (typeof file === "string" && /[\\/]steps[\\/][^\\/]+\.png$/.test(file)) {
      const out = NodePath.join(sidecarDir, `${NodePath.basename(file, ".png")}.json`);
      try {
        const raw = await page.evaluate(collectInPage);
        const requests = await drainRequests();
        NodeFS.writeFileSync(
          out,
          JSON.stringify({ url: page.url(), viewport: page.viewportSize(), ...raw, requests }),
        );
      } catch (error) {
        NodeFS.writeFileSync(out, JSON.stringify({ error: String(error?.message ?? error) }));
      }
    }
    return result;
  };
}
