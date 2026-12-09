// Loaded with NODE_OPTIONS=--import into every node process of a verify-twenty run, and inert unless the process is the
// verify-twenty CLI. In the CLI it (1) keeps server ports inside the stream's range and (2) on `drive`, records the
// element index of every step screenshot.
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const argv = process.argv;
if (argv[1]?.endsWith("verify-twenty.mjs") || argv[1]?.endsWith("/vt.mjs")) {
  patchPorts();
  if (argv[2] === "drive" && process.env.VD_SIDECAR_DIR) {
    const repoRoot = NodePath.resolve(process.env.VT_LIB, "../../../../..");
    const playwright = await import(
      NodeURL.pathToFileURL(NodePath.join(repoRoot, "node_modules/playwright/index.mjs")).href
    );
    const { hookBrowserType } = await import("./hook.mjs");
    hookBrowserType(playwright.chromium, process.env.VD_SIDECAR_DIR);
  }
}

function patchPorts() {
  const [low, high] = (process.env.VD_PORT_RANGE ?? "4130-4149").split("-").map(Number);
  const handedOut = new Set();
  const listening = () => {
    try {
      const out = NodeChildProcess.execFileSync(
        "lsof",
        ["-nP", `-iTCP:${low}-${high}`, "-sTCP:LISTEN", "-Fn"],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      return new Set([...out.matchAll(/^n.*:(\d+)$/gm)].map((m) => Number(m[1])));
    } catch {
      return new Set();
    }
  };
  const pick = () => {
    const used = listening();
    for (let port = low; port <= high; port++) {
      if (used.has(port) || handedOut.has(port)) continue;
      handedOut.add(port);
      return port;
    }
    throw new Error(`no free port in ${low}-${high}`);
  };
  const original = NodeNet.Server.prototype.listen;
  NodeNet.Server.prototype.listen = function (...args) {
    if (args[0] === 0) args[0] = pick();
    else if (args[0] && typeof args[0] === "object" && args[0].port === 0)
      args[0] = { ...args[0], port: pick() };
    return original.apply(this, args);
  };
}
