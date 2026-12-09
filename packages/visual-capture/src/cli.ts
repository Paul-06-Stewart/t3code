#!/usr/bin/env node
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { repositoryName } from "./bundle/repository.ts";
import { openStore, readBundle, writeBundle, bundlePath } from "./bundle/store.ts";
import { launchBrowser } from "./capture/browser.ts";
import { pickPort, startDevServer, startRssSampler } from "./capture/process.ts";
import { harnessDigest, runCapture, type Scheme, type Viewport } from "./capture/run.ts";
import { changedFilesBetween, ensureWorktree, resolveSha } from "./capture/worktree.ts";
import { HOOK_CHECK, installCommitMsgHook } from "./hook/install.ts";
import { parseRoutesFile, resolveRoutes } from "./routes/resolve.ts";
import { writeNextWrapper } from "./wrap/next.ts";

const HERE = import.meta.dirname;
const ADAPTER_VERSION = "visual-capture/1";
const PORT_BASE = Number(process.env.VD_PORT_BASE ?? 4110);
const PORT_COUNT = Number(process.env.VD_PORT_COUNT ?? 20);

const USAGE = `t3-evidence <command>
  capture --adapter verify-twenty --repo <crm worktree> --sha <sha> [--journeys <ids|all>] [--worktree <NodePath>]
          [--port-range 4130-4149] [--producer agent|ci] [--force]
  capture --repo <NodePath> --sha <sha> [--changed-from <baseSha> | --changed-files <file>] [--routes <file> | --routes-from <sha>]
          [--worktree <NodePath>] [--env K=V]... [--viewports 1440x900,390x844] [--no-dark] [--no-states] [--max-routes 24]
          [--max-surfaces 40] [--producer agent|ci] [--force]
  routes  --repo <NodePath> --sha <sha> (--changed-from <baseSha> | --changed-files <file>)
  hook install [--repo <NodePath>]
  status  --sha <sha> [--repo <NodePath>]`;

const log = (message: string) => process.stderr.write(`${message}\n`);
const fail = (message: string): never => {
  log(message);
  process.exit(2);
};

function optionsFor(args: string[]) {
  return NodeUtil.parseArgs({
    args,
    allowPositionals: true,
    options: {
      repo: { type: "string", default: process.cwd() },
      sha: { type: "string" },
      "changed-from": { type: "string" },
      "changed-files": { type: "string" },
      routes: { type: "string" },
      "routes-from": { type: "string" },
      worktree: { type: "string" },
      env: { type: "string", multiple: true, default: [] },
      viewports: { type: "string", default: "1440x900,390x844" },
      "no-dark": { type: "boolean", default: false },
      "no-states": { type: "boolean", default: false },
      "max-routes": { type: "string", default: "24" },
      "max-surfaces": { type: "string", default: "40" },
      producer: { type: "string", default: "agent" },
      force: { type: "boolean", default: false },
      adapter: { type: "string" },
      journeys: { type: "string", default: "all" },
      "port-range": { type: "string", default: "4130-4149" },
    },
  }).values;
}

type Values = ReturnType<typeof optionsFor>;

function changedSet(values: Values, repo: string, sha: string): string[] | null {
  if (values["changed-files"])
    return NodeFS.readFileSync(values["changed-files"], "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  if (values["changed-from"])
    return changedFilesBetween(repo, resolveSha(repo, values["changed-from"]), sha);
  return null;
}

async function capture(values: Values): Promise<void> {
  if (values.adapter === "verify-twenty") {
    if (!values.sha) fail("--sha is required");
    const { captureVerifyTwenty } = await import("./adapters/verifyTwenty.ts");
    await captureVerifyTwenty({
      repo: values.repo,
      sha: values.sha!,
      journeys: values.journeys!,
      ...(values.worktree ? { worktree: values.worktree } : {}),
      producer: values.producer === "ci" ? "ci" : "agent",
      force: values.force,
      portRange: values["port-range"]!,
      log,
    });
    return;
  } else if (values.adapter) fail(`unknown --adapter ${values.adapter}`);
  const repo = NodePath.resolve(values.repo);
  if (!values.sha) fail("--sha is required");
  const sha = resolveSha(repo, values.sha!);
  const store = openStore(repo);
  const existing = readBundle(store, sha);
  if (existing && !values.force) {
    process.stdout.write(
      `${JSON.stringify({ sha, cached: true, bundle: bundlePath(store, sha) })}\n`,
    );
    return;
  }
  const env: Record<string, string> = {};
  for (const pair of values.env ?? []) {
    const eq = pair.indexOf("=");
    if (eq <= 0) return fail(`--env ${pair}: expected KEY=VALUE`);
    env[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  const t0 = Date.now();
  const sampler = startRssSampler();
  const worktree = ensureWorktree(repo, sha, store.root, values.worktree);
  const changed = changedSet(values, repo, sha);

  let routes: string[];
  let routeSource: string;
  let dynamicSkipped: ReadonlyArray<string> = [];
  if (values.routes) {
    routes = parseRoutesFile(NodeFS.readFileSync(values.routes, "utf8"));
    routeSource = "routes-file";
  } else if (values["routes-from"]) {
    const other = readBundle(store, resolveSha(repo, values["routes-from"]));
    if (!other) return fail(`no bundle for --routes-from ${values["routes-from"]}`);
    routes = other.journeys.flatMap((j) => j.covers);
    routeSource = `bundle:${values["routes-from"]}`;
  } else if (changed) {
    const resolved = resolveRoutes(worktree.path, changed);
    routes = [...resolved.routes];
    dynamicSkipped = resolved.dynamicSkipped;
    routeSource = "resolver";
  } else
    return fail(
      "pass --routes, --routes-from, or a changed set (--changed-from / --changed-files)",
    );
  if (routes.length === 0)
    return fail("no routes to capture (the resolver found none); pass --routes <file>");
  const maxRoutes = Number(values["max-routes"]);
  if (routes.length > maxRoutes) {
    log(`WARN ${routes.length} routes; capturing the first ${maxRoutes} (--max-routes)`);
    routes = routes.slice(0, maxRoutes);
  }
  const viewports = values
    .viewports!.split(",")
    .map((v) => v.split("x").map(Number) as unknown as Viewport);
  const schemes: Scheme[] = values["no-dark"] ? ["light"] : ["light", "dark"];

  writeNextWrapper(worktree.path);
  const port = await pickPort(PORT_BASE, PORT_COUNT);
  log(
    `capture ${sha.slice(0, 8)} in ${worktree.path} on :${port} (${routes.length} routes, ${routeSource})`,
  );
  const server = await startDevServer({
    cwd: worktree.path,
    command: ["node", "node_modules/next/dist/bin/next", "dev", "-p", String(port)],
    port,
    env: { NEXT_TELEMETRY_DISABLED: "1", VD_ROOT: worktree.path, ...env },
    logFile: NodePath.join(store.root, "logs", `dev-${sha.slice(0, 12)}.log`),
    readyPattern: /Ready in|ready started|✓ Ready/,
  });
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    browser = await launchBrowser();
    const captured = await runCapture({
      browser,
      store,
      baseUrl: server.url,
      routes,
      viewports,
      schemes,
      changedFiles: new Set(values["no-states"] ? [] : (changed ?? [])),
      maxSurfaces: Number(values["max-surfaces"]),
      log,
    });
    const bundle = {
      schemaVersion: 1,
      repository: repositoryName(repo),
      sha,
      harnessDigest: harnessDigest(
        [
          "loader/stamp.cjs",
          "loader/vd-src-loader.cjs",
          "capture/run.ts",
          "capture/collect.ts",
          "capture/stabilize.ts",
          "capture/volatile.ts",
        ].map((f) => NodePath.join(HERE, f)),
        { viewports, schemes, adapter: ADAPTER_VERSION },
      ),
      build: {
        bundler: "webpack",
        mode: "dev",
        adapterVersion: ADAPTER_VERSION,
        nodeVersion: process.version,
      },
      producer: values.producer === "ci" ? "ci" : "agent",
      capturedAt: new Date().toISOString(),
      journeys: captured.journeys,
      surfaces: captured.surfaces,
    };
    writeBundle(store, bundle);
    sampler.stop();
    process.stdout.write(
      `${JSON.stringify({
        sha,
        bundle: bundlePath(store, sha),
        routes,
        routeSource,
        dynamicSkipped,
        journeys: captured.journeys.length,
        steps: captured.journeys.reduce((n, j) => n + j.steps.length, 0),
        surfaces: captured.surfaces.length,
        verdicts: captured.journeys.map((j) => j.verdict),
        wallSeconds: Math.round((Date.now() - t0) / 100) / 10,
        peakRssMb: sampler.peakMb(),
      })}\n`,
    );
  } finally {
    sampler.stop();
    await browser?.close();
    await server.stop();
  }
}

function status(values: Values): void {
  const repo = NodePath.resolve(values.repo);
  if (!values.sha) fail("--sha is required");
  const sha = resolveSha(repo, values.sha!);
  const store = openStore(repo);
  const bundle = readBundle(store, sha);
  if (!bundle) {
    process.stdout.write(`${JSON.stringify({ sha, captured: false })}\n`);
    process.exit(1);
  }
  const steps = bundle!.journeys.flatMap((j) => j.steps);
  process.stdout.write(
    `${JSON.stringify({
      sha,
      captured: true,
      capturedAt: bundle!.capturedAt,
      producer: bundle!.producer,
      build: bundle!.build,
      journeys: bundle!.journeys.length,
      steps: steps.length,
      surfaces: bundle!.surfaces.length,
      verdicts: bundle!.journeys.map((j) => j.verdict),
    })}\n`,
  );
}

const [command, ...rest] = process.argv.slice(2);
if (command === "capture") await capture(optionsFor(rest));
else if (command === "status") status(optionsFor(rest));
else if (command === "routes") {
  const values = optionsFor(rest);
  const repo = NodePath.resolve(values.repo);
  if (!values.sha) fail("--sha is required");
  const sha = resolveSha(repo, values.sha!);
  const changed = changedSet(values, repo, sha) ?? fail("pass --changed-from or --changed-files");
  const worktree = ensureWorktree(repo, sha, openStore(repo).root, values.worktree);
  process.stdout.write(`${JSON.stringify(resolveRoutes(worktree.path, changed!))}\n`);
} else if (command === "hook" && rest[0] === "install") {
  const values = optionsFor(rest.slice(1));
  const result = installCommitMsgHook(NodePath.resolve(values.repo));
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.status === "refused")
    fail(
      `t3-evidence: ${result.reason}.\nAdd this check to your own commit-msg hook instead (it warns, or blocks with T3_VISUAL_REQUIRE_CAPTION=1):\n\n${HOOK_CHECK}`,
    );
} else fail(USAGE);
