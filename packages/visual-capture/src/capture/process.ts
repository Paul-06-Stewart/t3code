import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

/** RSS of the union of the process trees under `roots`, counting a process once. */
export function treesRssKb(roots: ReadonlyArray<number>): number {
  const rows = NodeChildProcess.execFileSync("ps", ["-axo", "pid=,ppid=,rss="], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number) as [number, number, number]);
  const kids = new Map<number, number[]>();
  const rss = new Map<number, number>();
  for (const [pid, ppid, kb] of rows) {
    rss.set(pid, kb);
    const list = kids.get(ppid);
    if (list) list.push(pid);
    else kids.set(ppid, [pid]);
  }
  let sum = 0;
  const seen = new Set<number>();
  const stack = [...roots];
  while (stack.length > 0) {
    const pid = stack.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    sum += rss.get(pid) ?? 0;
    stack.push(...(kids.get(pid) ?? []));
  }
  return sum;
}

export const treeRssKb = (root: number): number => treesRssKb([root]);

/** Samples the RSS of this process and its descendants (dev server, browser) and keeps the peak. */
export function startRssSampler(intervalMs = 250): { peakMb: () => number; stop: () => void } {
  let peakKb = 0;
  const sample = () => {
    try {
      peakKb = Math.max(peakKb, treeRssKb(process.pid));
    } catch {}
  };
  sample();
  const timer = setInterval(sample, intervalMs);
  return {
    peakMb: () => Math.round(peakKb / 1024),
    stop: () => {
      sample();
      clearInterval(timer);
    },
  };
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = NodeNet.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, () => server.close(() => resolve(true)));
  });
}

export async function pickPort(base: number, count: number): Promise<number> {
  for (let port = base; port < base + count; port++) if (await portFree(port)) return port;
  throw new Error(`no free port in ${base}-${base + count - 1}`);
}

export interface DevServer {
  readonly url: string;
  readonly pid: number;
  readonly stop: () => Promise<void>;
}

export interface DevServerOptions {
  readonly cwd: string;
  readonly command: ReadonlyArray<string>;
  readonly port: number;
  readonly env: Readonly<Record<string, string>>;
  readonly logFile: string;
  readonly readyPattern: RegExp;
  readonly readyTimeoutMs?: number;
}

/** Starts one process group; stop() signals only the group this call spawned. */
export async function startDevServer(options: DevServerOptions): Promise<DevServer> {
  NodeFS.mkdirSync(NodePath.dirname(options.logFile), { recursive: true });
  const out = NodeFS.openSync(options.logFile, "w");
  const [bin, ...args] = options.command;
  const child: NodeChildProcess.ChildProcess = NodeChildProcess.spawn(bin!, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    detached: true,
    stdio: ["ignore", out, out],
  });
  const state = { exited: false };
  child.once("exit", () => {
    state.exited = true;
  });
  const pid = child.pid!;
  const stop = async () => {
    if (state.exited) return;
    try {
      process.kill(-pid, "SIGTERM");
    } catch {}
    for (let i = 0; i < 50 && !state.exited; i++) await new Promise((r) => setTimeout(r, 100));
    if (!state.exited) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {}
    }
  };
  const deadline = Date.now() + (options.readyTimeoutMs ?? 120_000);
  while (!options.readyPattern.test(NodeFS.readFileSync(options.logFile, "utf8"))) {
    if (state.exited || Date.now() > deadline) {
      await stop();
      throw new Error(
        `dev server did not become ready (${state.exited ? "exited" : "timeout"}); see ${options.logFile}`,
      );
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return { url: `http://localhost:${options.port}`, pid, stop };
}
