import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { chromium, type Browser } from "playwright-core";

function newestHeadlessShell(): string | undefined {
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ??
    NodePath.join(NodeOS.homedir(), "Library", "Caches", "ms-playwright");
  const linuxCache = NodePath.join(NodeOS.homedir(), ".cache", "ms-playwright");
  for (const dir of [cache, linuxCache]) {
    if (!NodeFS.existsSync(dir)) continue;
    const shells = NodeFS.readdirSync(dir)
      .filter((name) => name.startsWith("chromium_headless_shell-"))
      .toSorted()
      .reverse();
    for (const shell of shells) {
      for (const sub of NodeFS.readdirSync(NodePath.join(dir, shell))) {
        const exe = NodePath.join(dir, shell, sub, "chrome-headless-shell");
        if (NodeFS.existsSync(exe)) return exe;
      }
    }
  }
  return undefined;
}

/** playwright-core's own browser when installed, else the newest cached headless shell. */
export async function launchBrowser(): Promise<Browser> {
  const explicit = process.env.VD_CHROME;
  if (explicit) return chromium.launch({ executablePath: explicit });
  const own = chromium.executablePath();
  if (own && NodeFS.existsSync(own)) return chromium.launch();
  const fallback = newestHeadlessShell();
  if (!fallback)
    throw new Error("no Chromium found; set VD_CHROME or run `playwright install chromium`");
  return chromium.launch({ executablePath: fallback });
}
