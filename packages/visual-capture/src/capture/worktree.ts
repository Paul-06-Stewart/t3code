import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const git = (cwd: string, args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

export function resolveSha(repo: string, rev: string): string {
  return git(repo, ["rev-parse", "--verify", `${rev}^{commit}`]);
}

export function changedFilesBetween(repo: string, base: string, head: string): string[] {
  return git(repo, ["diff", "--name-only", "--no-renames", `${base}`, `${head}`])
    .split("\n")
    .filter(Boolean);
}

const INSTALL: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ["pnpm-lock.yaml", ["pnpm", "install", "--frozen-lockfile"]],
  ["package-lock.json", ["npm", "ci"]],
  ["yarn.lock", ["yarn", "install", "--frozen-lockfile"]],
  ["bun.lock", ["bun", "install", "--frozen-lockfile"]],
];

const isWrapper = (file: string): boolean =>
  NodeFS.statSync(file, { throwIfNoEntry: false })?.isFile() === true &&
  NodeFS.readFileSync(file, "utf8").startsWith("// VD-WRAPPER");

export interface WorktreeHandle {
  readonly path: string;
  readonly created: boolean;
}

/** Captures run only in a detached worktree this tool owns under the store; an explicit one must be clean. */
export function ensureWorktree(
  repo: string,
  sha: string,
  storeRoot: string,
  explicit?: string,
  options: { readonly install?: boolean } = {},
): WorktreeHandle {
  const install = options.install ?? true;
  if (explicit) {
    const head = git(explicit, ["rev-parse", "HEAD"]);
    if (head !== sha) throw new Error(`${explicit} is at ${head}, not ${sha}`);
    const dirty = git(explicit, ["status", "--porcelain"])
      .split("\n")
      .filter(Boolean)
      .filter(
        (row) => !(row.startsWith("?? ") && isWrapper(NodePath.join(explicit, row.slice(3)))),
      );
    if (dirty.length > 0)
      throw new Error(`${explicit} has uncommitted changes; pass a clean --worktree or omit it`);
    return { path: NodeFS.realpathSync.native(explicit), created: false };
  }
  const target = NodePath.join(storeRoot, "worktrees", sha.slice(0, 12));
  if (!NodeFS.existsSync(target)) git(repo, ["worktree", "add", "--detach", target, sha]);
  const lock = INSTALL.find(([file]) => NodeFS.existsSync(NodePath.join(target, file)));
  if (install && lock && !NodeFS.existsSync(NodePath.join(target, "node_modules"))) {
    NodeChildProcess.execFileSync(lock[1][0]!, lock[1].slice(1), { cwd: target, stdio: "inherit" });
  }
  return { path: NodeFS.realpathSync.native(target), created: true };
}
