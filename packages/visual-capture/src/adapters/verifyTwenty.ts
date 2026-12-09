import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { PNG } from "pngjs";
import { repositoryName } from "../bundle/repository.ts";
import { bundlePath, openStore, putBlob, readBundle, writeBundle } from "../bundle/store.ts";
import type { RawPage } from "../capture/collect.ts";
import { encodeIndex, indexElements } from "../capture/elements.ts";
import { treesRssKb } from "../capture/process.ts";
import type { JourneyOut, StepOut } from "../capture/run.ts";
import { ensureWorktree, resolveSha } from "../capture/worktree.ts";
import { writeViteWrapper } from "../wrap/vite.ts";

const ADAPTER_VERSION = "verify-twenty/1";
const ADAPTER_DIR = NodePath.resolve(import.meta.dirname, "../../adapters/verify-twenty");
const SKILL_DIRS = [".cursor/skills/verify-twenty", ".claude/skills/verify-twenty"];
const JOURNEY_DIRS = [
  ".cursor/skills/verify-twenty/features/journeys",
  ...(process.env.VD_EXTRA_JOURNEY_DIRS ?? "").split(NodePath.delimiter).filter(Boolean),
];
const FRONT_DIR = "packages/twenty-front";
const INSTANCE = "vd";
const VIEWPORT = { width: 1440, height: 900 } as const;

export interface VerifyTwentyOptions {
  readonly repo: string;
  readonly sha: string;
  /** Comma-separated journey ids (file names without `.journey.mts`) or `all`. */
  readonly journeys: string;
  readonly worktree?: string;
  readonly producer: "agent" | "ci";
  readonly force: boolean;
  readonly portRange: string;
  readonly log: (message: string) => void;
}

interface HarnessResult {
  readonly code: number | null;
  readonly stdout: string;
}

interface RunRecord {
  readonly verdict: "pass" | "fail" | "error";
  readonly journey: { title: string; covers: ReadonlyArray<string> } | null;
  readonly steps: ReadonlyArray<{
    index: number;
    name: string;
    status: "pass" | "fail";
    screenshot: string | null;
    aria: string | null;
  }>;
}

interface Sidecar extends Partial<RawPage> {
  readonly url?: string;
  readonly viewport?: { width: number; height: number } | null;
  readonly requests?: StepOut["requests"];
  readonly error?: string;
}

function skillDir(worktree: string): string {
  const found = SKILL_DIRS.find((dir) =>
    NodeFS.existsSync(NodePath.join(worktree, dir, "verify-twenty.mjs")),
  );
  if (!found)
    throw new Error(`no verify-twenty skill under ${worktree} (${SKILL_DIRS.join(", ")})`);
  return NodePath.join(worktree, found);
}

function listJourneys(worktree: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const dir of JOURNEY_DIRS) {
    const abs = NodePath.join(worktree, dir);
    if (!NodeFS.existsSync(abs)) continue;
    for (const name of NodeFS.readdirSync(abs).toSorted())
      if (name.endsWith(".journey.mts"))
        files.set(name.replace(/\.journey\.mts$/, ""), NodePath.join(abs, name));
  }
  return files;
}

/** The node the repo asks for in .nvmrc, from nvm when installed there; otherwise the node running this CLI. */
function nodeBinFor(worktree: string): string {
  const nvmrc = NodePath.join(worktree, ".nvmrc");
  if (!NodeFS.existsSync(nvmrc)) return NodePath.dirname(process.execPath);
  const version = NodeFS.readFileSync(nvmrc, "utf8").trim().replace(/^v/, "");
  const nvmDir = process.env.NVM_DIR ?? NodePath.join(NodeOS.homedir(), ".nvm");
  const bin = NodePath.join(nvmDir, "versions", "node", `v${version}`, "bin");
  return NodeFS.existsSync(NodePath.join(bin, "node")) ? bin : NodePath.dirname(process.execPath);
}

function frontBuildHasStamps(dir: string): boolean {
  const assets = NodePath.join(dir, "assets");
  if (!NodeFS.existsSync(assets)) return false;
  return NodeFS.readdirSync(assets).some(
    (name) =>
      name.endsWith(".js") &&
      NodeFS.readFileSync(NodePath.join(assets, name), "utf8").includes("data-vd-src"),
  );
}

/** A front build made without the wrapper has no stamps; forgetting it makes `launch` rebuild it. */
function invalidateUnstampedFrontBuild(worktree: string, log: (m: string) => void): void {
  const stampFile = NodePath.join(worktree, ".verify-twenty", "build-stamp.json");
  if (!NodeFS.existsSync(stampFile)) return;
  const stamp = JSON.parse(NodeFS.readFileSync(stampFile, "utf8")) as Record<string, unknown>;
  if (!stamp.front || frontBuildHasStamps(NodePath.join(worktree, FRONT_DIR, "build"))) return;
  log("front build has no source stamps; forcing a rebuild with the vite wrapper");
  delete stamp.front;
  NodeFS.writeFileSync(stampFile, `${JSON.stringify(stamp, null, 2)}\n`);
}

function parseEnvelope(stdout: string): {
  ok?: boolean;
  evidencePath?: string;
  error?: { code?: string; message?: string; details?: unknown };
  result?: unknown;
} {
  const start = stdout.indexOf("{");
  if (start < 0) return {};
  try {
    return JSON.parse(stdout.slice(start));
  } catch {
    return {};
  }
}

function daemonPids(worktree: string): number[] {
  try {
    const state = JSON.parse(
      NodeFS.readFileSync(
        NodePath.join(worktree, ".verify-twenty", "instances", INSTANCE, "state.json"),
        "utf8",
      ),
    ) as { daemons?: Record<string, { process?: { pid?: number } }> };
    return Object.values(state.daemons ?? {}).flatMap((d) =>
      typeof d.process?.pid === "number" ? [d.process.pid] : [],
    );
  } catch {
    return [];
  }
}

/** Peak RSS of this process tree plus the instance daemons (reparented away from it), and of its containers. */
function startStackSampler(worktree: string) {
  let hostKb = 0;
  let containersMb = 0;
  const sample = () => {
    try {
      hostKb = Math.max(hostKb, treesRssKb([process.pid, ...daemonPids(worktree)]));
    } catch {}
  };
  let dockerBusy = false;
  const sampleDocker = () => {
    if (dockerBusy) return;
    dockerBusy = true;
    NodeChildProcess.execFile(
      "docker",
      ["ps", "-q", "--filter", `name=vt-${INSTANCE}-`],
      { encoding: "utf8", timeout: 20_000 },
      (listError, ids) => {
        const containerIds = ids.split("\n").filter((id) => id.length > 0);
        if (listError || containerIds.length === 0) {
          dockerBusy = false;
          return;
        }
        NodeChildProcess.execFile(
          "docker",
          ["stats", "--no-stream", "--format", "{{.MemUsage}}", ...containerIds],
          { encoding: "utf8", timeout: 20_000 },
          (error, out) => {
            dockerBusy = false;
            if (error) return;
            let total = 0;
            for (const line of out.split("\n")) {
              const match = /^([\d.]+)\s*(KiB|MiB|GiB)/.exec(line.trim());
              if (match)
                total += Number(match[1]) * { KiB: 1 / 1024, MiB: 1, GiB: 1024 }[match[2] as "MiB"];
            }
            containersMb = Math.max(containersMb, total);
          },
        );
      },
    );
  };
  sample();
  const fast = setInterval(sample, 500);
  const slow = setInterval(sampleDocker, 5000);
  return {
    peakHostMb: () => Math.round(hostKb / 1024),
    peakContainersMb: () => Math.round(containersMb),
    stop: () => {
      sample();
      clearInterval(fast);
      clearInterval(slow);
    },
  };
}

function runHarness(
  launcher: string,
  worktree: string,
  nodeBin: string,
  env: NodeJS.ProcessEnv,
  args: ReadonlyArray<string>,
  log: (m: string) => void,
  timeoutMs: number,
): Promise<HarnessResult> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(NodePath.join(nodeBin, "node"), [launcher, ...args], {
      cwd: worktree,
      env: { ...env, VT_LIB: NodePath.join(skillDir(worktree), "lib", "cli.mts") },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => log(chunk.toString().trimEnd()));
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, "SIGTERM");
      } catch {}
    }, timeoutMs);
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout });
    });
  });
}

const pixelHash = (png: Buffer) =>
  NodeCrypto.createHash("sha256").update(PNG.sync.read(png).data).digest("hex");

interface BuiltJourney {
  readonly journey: JourneyOut;
  readonly elements: number;
  readonly withSource: number;
  readonly withCalls: number;
}

function buildJourney(
  store: ReturnType<typeof openStore>,
  journeyId: string,
  evidencePath: string,
  sidecarDir: string,
  fallbackVerdict: JourneyOut["verdict"],
  log: (m: string) => void,
): BuiltJourney {
  const run = JSON.parse(
    NodeFS.readFileSync(NodePath.join(evidencePath, "run.json"), "utf8"),
  ) as RunRecord;
  const journey: JourneyOut = {
    journeyId,
    title: run.journey?.title || journeyId,
    covers: [...(run.journey?.covers ?? [])],
    verdict: run.verdict ?? fallbackVerdict,
    steps: [],
  };
  const used = new Set<string>();
  const counts = { elements: 0, withSource: 0, withCalls: 0 };
  for (const step of run.steps) {
    if (!step.screenshot || !NodeFS.existsSync(step.screenshot)) {
      log(`  skip step ${step.index} "${step.name}": no page screenshot`);
      continue;
    }
    const label = NodePath.basename(step.screenshot, ".png");
    let stepId = label;
    for (let n = 2; used.has(stepId); n++) stepId = `${label}~${n}`;
    used.add(stepId);
    const sidecarFile = NodePath.join(sidecarDir, `${label}.json`);
    const sidecar: Sidecar = NodeFS.existsSync(sidecarFile)
      ? (JSON.parse(NodeFS.readFileSync(sidecarFile, "utf8")) as Sidecar)
      : { error: "no sidecar" };
    if (sidecar.error) log(`  step ${step.index}: element index unavailable (${sidecar.error})`);
    const indexed = indexElements(sidecar.elements ?? []);
    counts.elements += indexed.length;
    counts.withSource += indexed.filter((el) => el.source).length;
    counts.withCalls += indexed.filter((el) => el.calls.length > 0).length;
    const png = NodeFS.readFileSync(step.screenshot);
    const aria =
      step.aria && NodeFS.existsSync(step.aria)
        ? putBlob(store, NodeFS.readFileSync(step.aria))
        : null;
    journey.steps.push({
      stepId,
      index: journey.steps.length,
      title: step.name,
      url: (sidecar.url ?? "").replace(/(https?:\/\/[^/:]+):\d+/, "$1:PORT"),
      viewport: sidecar.viewport ?? { ...VIEWPORT },
      colorScheme: "light",
      state: null,
      screenshot: putBlob(store, png),
      pixelHash: pixelHash(png),
      aria,
      elements: putBlob(store, encodeIndex(indexed)),
      fixedRects: sidecar.fixedRects ?? [],
      requests: sidecar.requests ?? [],
    });
  }
  return { journey, ...counts };
}

function adapterDigest(extra: unknown): string {
  const hash = NodeCrypto.createHash("sha256");
  const files = [
    "preload.mjs",
    "hook.mjs",
    "vt.mjs",
    "shims/npx",
    "shims/fallback/ss",
    "../../src/capture/collect.ts",
    "../../src/loader/stamp.cjs",
    "../../src/loader/vite-plugin.ts",
  ];
  for (const file of files)
    hash.update(file).update(NodeFS.readFileSync(NodePath.join(ADAPTER_DIR, file)));
  return hash.update(JSON.stringify(extra)).digest("hex");
}

export async function captureVerifyTwenty(options: VerifyTwentyOptions): Promise<void> {
  const { log } = options;
  const repo = NodePath.resolve(options.repo);
  const sha = resolveSha(repo, options.sha);
  const store = openStore(repo);
  if (readBundle(store, sha) && !options.force) {
    process.stdout.write(
      `${JSON.stringify({ sha, cached: true, bundle: bundlePath(store, sha) })}\n`,
    );
    return;
  }
  const t0 = Date.now();
  const worktree = ensureWorktree(repo, sha, store.root, options.worktree, { install: false }).path;
  const available = listJourneys(worktree);
  const wanted =
    options.journeys === "all"
      ? [...available.keys()]
      : options.journeys.split(",").map((j) => j.trim());
  for (const id of wanted)
    if (!available.has(id))
      throw new Error(`unknown journey "${id}"; available: ${[...available.keys()].join(", ")}`);

  const nodeBin = nodeBinFor(worktree);
  const nodeVersion = NodeChildProcess.execFileSync(NodePath.join(nodeBin, "node"), ["-v"], {
    encoding: "utf8",
  }).trim();
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: [
      NodePath.join(ADAPTER_DIR, "shims"),
      nodeBin,
      process.env.PATH ?? "",
      NodePath.join(ADAPTER_DIR, "shims", "fallback"),
    ].join(NodePath.delimiter),
    NODE_OPTIONS: [
      process.env.NODE_OPTIONS,
      `--import ${NodePath.join(ADAPTER_DIR, "preload.mjs")}`,
    ]
      .filter(Boolean)
      .join(" "),
    VD_PORT_RANGE: options.portRange,
    NX_DAEMON: "false",
  };
  const launcher = NodePath.join(store.root, "run", "vt.mjs");
  NodeFS.mkdirSync(NodePath.dirname(launcher), { recursive: true });
  NodeFS.copyFileSync(NodePath.join(ADAPTER_DIR, "vt.mjs"), launcher);
  const sampler = startStackSampler(worktree);
  const timings: Record<string, number> = {};
  const journeys: JourneyOut[] = [];
  const journeySummaries: Array<Record<string, unknown>> = [];
  try {
    if (!NodeFS.existsSync(NodePath.join(worktree, "node_modules"))) {
      log("yarn install --immutable");
      const t = Date.now();
      NodeChildProcess.execFileSync("yarn", ["install", "--immutable"], {
        cwd: worktree,
        env: { ...baseEnv, NODE_OPTIONS: process.env.NODE_OPTIONS },
        stdio: ["ignore", "ignore", "inherit"],
      });
      timings.installSeconds = (Date.now() - t) / 1000;
    }
    const wrapper = writeViteWrapper(NodePath.join(worktree, FRONT_DIR), { root: worktree });
    invalidateUnstampedFrontBuild(worktree, log);

    log(`launch ${sha.slice(0, 8)} (front wrapper ${NodePath.relative(worktree, wrapper)})`);
    let t = Date.now();
    const launch = await runHarness(
      launcher,
      worktree,
      nodeBin,
      baseEnv,
      ["launch", "--name", INSTANCE],
      log,
      3_600_000,
    );
    timings.launchSeconds = (Date.now() - t) / 1000;
    const launchEnvelope = parseEnvelope(launch.stdout);
    if (launch.code !== 0 || launchEnvelope.ok === false)
      throw new Error(
        `launch failed (exit ${launch.code}): ${launchEnvelope.error?.code ?? ""} ${launchEnvelope.error?.message ?? launch.stdout.slice(0, 500)}\n${JSON.stringify(launchEnvelope.error?.details ?? {}).slice(0, 3000)}`,
      );
    if (!frontBuildHasStamps(NodePath.join(worktree, "packages/twenty-server/dist/front")))
      throw new Error("the served front build carries no data-vd-src stamps");

    for (const id of wanted) {
      const sidecarDir = NodePath.join(store.root, "tmp", `sidecar-${sha.slice(0, 12)}-${id}`);
      NodeFS.rmSync(sidecarDir, { recursive: true, force: true });
      t = Date.now();
      log(`drive ${id}`);
      const drive = await runHarness(
        launcher,
        worktree,
        nodeBin,
        { ...baseEnv, VD_SIDECAR_DIR: sidecarDir },
        ["drive", available.get(id)!, "--name", INSTANCE, "--no-video"],
        log,
        900_000,
      );
      const seconds = Math.round((Date.now() - t) / 100) / 10;
      const envelope = parseEnvelope(drive.stdout);
      let built: BuiltJourney;
      if (
        envelope.evidencePath &&
        NodeFS.existsSync(NodePath.join(envelope.evidencePath, "run.json"))
      )
        built = buildJourney(
          store,
          id,
          envelope.evidencePath,
          sidecarDir,
          drive.code === 0 ? "pass" : "fail",
          log,
        );
      else {
        log(
          `drive ${id} produced no evidence: ${envelope.error?.message ?? drive.stdout.slice(0, 300)}`,
        );
        built = {
          journey: { journeyId: id, title: id, covers: [], verdict: "error", steps: [] },
          elements: 0,
          withSource: 0,
          withCalls: 0,
        };
      }
      const { journey } = built;
      journeys.push(journey);
      journeySummaries.push({
        journey: id,
        verdict: journey.verdict,
        steps: journey.steps.length,
        elements: built.elements,
        withSource: built.withSource,
        withCalls: built.withCalls,
        seconds,
      });
      NodeFS.rmSync(sidecarDir, { recursive: true, force: true });
    }

    const bundle = {
      schemaVersion: 1,
      repository: repositoryName(repo),
      sha,
      harnessDigest: adapterDigest({ journeys: wanted, viewport: VIEWPORT }),
      build: { bundler: "vite", mode: "prod", adapterVersion: ADAPTER_VERSION, nodeVersion },
      producer: options.producer,
      capturedAt: new Date().toISOString(),
      journeys,
      surfaces: [],
    };
    writeBundle(store, bundle);
    sampler.stop();
    process.stdout.write(
      `${JSON.stringify({
        sha,
        bundle: bundlePath(store, sha),
        adapter: "verify-twenty",
        journeys: journeySummaries,
        steps: journeys.reduce((n, j) => n + j.steps.length, 0),
        timings,
        wallSeconds: Math.round((Date.now() - t0) / 100) / 10,
        peakRssMb: sampler.peakHostMb(),
        peakContainersMb: sampler.peakContainersMb(),
      })}\n`,
    );
  } finally {
    sampler.stop();
    log("cleanup");
    await runHarness(
      launcher,
      worktree,
      nodeBin,
      baseEnv,
      ["cleanup", "--name", INSTANCE],
      log,
      300_000,
    ).catch((error) => log(`cleanup failed: ${String(error)}`));
  }
}
