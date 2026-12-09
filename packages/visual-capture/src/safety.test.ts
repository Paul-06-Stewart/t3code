import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { openStore } from "./bundle/store.ts";
import { ensureWorktree } from "./capture/worktree.ts";
import { installCommitMsgHook } from "./hook/install.ts";
import { writeNextWrapper } from "./wrap/next.ts";

const packageRoot = NodePath.resolve(import.meta.dirname, "..");
const cli = NodePath.join(packageRoot, "src/cli.ts");
const scratch = NodeFS.realpathSync.native(
  NodeFS.mkdtempSync(NodePath.join(packageRoot, ".tmp-safety-")),
);
const started: number[] = [];
afterAll(() => {
  for (const pid of started) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  NodeFS.rmSync(scratch, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  NodeChildProcess.execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const write = (root: string, rel: string, text: string, mode?: number) => {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, rel)), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(root, rel), text, mode ? { mode } : {});
};
const newRepo = (name: string, files: Record<string, string> = { "README.md": "x\n" }) => {
  const repo = NodePath.join(scratch, name);
  NodeFS.mkdirSync(repo);
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  for (const [rel, text] of Object.entries(files)) write(repo, rel, text);
  git(repo, "add", "-f", ".");
  git(repo, "commit", "-q", "-m", "init");
  return repo;
};
const runCli = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  NodeChildProcess.spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: 60_000,
  });
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("capture worktree", () => {
  it("never selects the user's checkouts at the sha, only one it owns under the store", () => {
    const repo = newRepo("wt-repo");
    const sha = git(repo, "rev-parse", "HEAD");
    const userTree = NodePath.join(scratch, "wt-user");
    git(repo, "worktree", "add", "-q", "--detach", userTree, sha);
    NodeFS.mkdirSync(NodePath.join(userTree, "node_modules"));
    NodeFS.mkdirSync(NodePath.join(repo, "node_modules"));
    const store = openStore(repo);
    const handle = ensureWorktree(repo, sha, store.root);
    const owned = NodeFS.realpathSync.native(NodePath.join(store.root, "worktrees"));
    expect(handle.path.startsWith(`${owned}${NodePath.sep}`)).toBe(true);
    expect(ensureWorktree(repo, sha, store.root).path).toBe(handle.path);
  });

  it("refuses an explicit --worktree with uncommitted changes", () => {
    const repo = newRepo("wt-dirty");
    const sha = git(repo, "rev-parse", "HEAD");
    write(repo, "scratch.txt", "wip\n");
    expect(() => ensureWorktree(repo, sha, openStore(repo).root, repo)).toThrow(
      /uncommitted changes/,
    );
  });

  it("writes the next wrapper without touching the shared info/exclude", () => {
    const repo = newRepo("wt-next", { "next.config.ts": "export default {};\n" });
    const exclude = NodePath.join(repo, ".git/info/exclude");
    const before = NodeFS.existsSync(exclude) ? NodeFS.readFileSync(exclude, "utf8") : "";
    writeNextWrapper(repo);
    const after = NodeFS.existsSync(exclude) ? NodeFS.readFileSync(exclude, "utf8") : "";
    expect(after).toBe(before);
  });
});

describe("commit-msg hook install", () => {
  it("refuses to touch a foreign hook and leaves it running under its own name", () => {
    const repo = newRepo("hook-foreign");
    const hook = NodePath.join(repo, ".git/hooks/commit-msg");
    NodeFS.writeFileSync(hook, "#!/bin/sh\necho husky\n", { mode: 0o755 });
    const result = runCli(["hook", "install", "--repo", repo]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("UI:");
    expect(NodeFS.readFileSync(hook, "utf8")).toBe("#!/bin/sh\necho husky\n");
    expect(NodeFS.readdirSync(NodePath.dirname(hook))).not.toContain("commit-msg.pre-t3-evidence");
  });

  it("refuses when core.hooksPath is set and writes nothing there", () => {
    const repo = newRepo("hook-path");
    git(repo, "config", "core.hooksPath", ".husky");
    const result = runCli(["hook", "install", "--repo", repo]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("core.hooksPath");
    expect(NodeFS.existsSync(NodePath.join(repo, ".husky"))).toBe(false);
  });

  it("installs into the default hooks dir and is idempotent", () => {
    const repo = newRepo("hook-default");
    expect(installCommitMsgHook(repo)).toMatchObject({ status: "installed" });
    expect(installCommitMsgHook(repo)).toMatchObject({ status: "unchanged" });
  });

  it("reads the UI trailer above the git commit -v scissors line", () => {
    const repo = newRepo("hook-verbose");
    installCommitMsgHook(repo);
    write(repo, "src/Button.tsx", "export const B = () => <b>x</b>;\n");
    git(repo, "add", ".");
    const out = NodeChildProcess.execFileSync(
      "sh",
      ["-c", `git -C "${repo}" commit -q -v -e -m "$MSG" 2>&1; echo "exit=$?"`],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_EDITOR: "true",
          T3_VISUAL_REQUIRE_CAPTION: "1",
          MSG: "feat: button\n\nUI: Button is bold now",
        },
      },
    );
    expect(out).not.toContain("no 'UI:' trailer");
    expect(out).toContain("exit=0");
  });
});

const FAKE_NEXT = `const http = require("node:http");
const fs = require("node:fs");
const port = Number(process.argv[process.argv.indexOf("-p") + 1]);
fs.writeFileSync(process.env.VD_TEST_PIDFILE, String(process.pid));
http.createServer((_q, r) => r.end("ok")).listen(port, () => console.log("✓ Ready in 1ms"));
`;

describe("capture cli", () => {
  it("stops the dev server when Chromium fails to launch", () => {
    const repo = newRepo("cli-chrome", {
      "next.config.ts": "export default {};\n",
      "node_modules/next/package.json": '{"name":"next"}\n',
      "node_modules/next/dist/bin/next": FAKE_NEXT,
    });
    const routes = NodePath.join(scratch, "cli-routes.txt");
    NodeFS.writeFileSync(routes, "/\n");
    const pidFile = NodePath.join(scratch, "cli-chrome.pid");
    const result = runCli(
      ["capture", "--repo", repo, "--sha", "HEAD", "--routes", routes, "--no-dark"],
      {
        VD_CHROME: NodePath.join(scratch, "missing-chrome"),
        VD_TEST_PIDFILE: pidFile,
        VD_PORT_BASE: "4190",
      },
    );
    expect(result.status).not.toBe(0);
    const pid = Number(NodeFS.readFileSync(pidFile, "utf8"));
    started.push(pid);
    expect(alive(pid)).toBe(false);
  });

  it("rejects --env without '='", () => {
    const repo = newRepo("cli-env");
    const result = runCli(["capture", "--repo", repo, "--sha", "HEAD", "--env", "KEY"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--env KEY");
  });
});
