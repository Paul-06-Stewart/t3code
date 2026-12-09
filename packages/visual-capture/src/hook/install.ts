import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const MARKER = "t3-evidence commit-msg hook";
const SCISSORS = "# ------------------------ >8 ------------------------";

const CHECK_LINE = `sed '/^${SCISSORS}$/,$d' "$1" | git stripspace --strip-comments | git interpret-trailers --parse | grep -q '^UI:'`;

export const HOOK_CHECK = `if git diff --cached --name-only --diff-filter=ACMR | grep -Eq '\\.(tsx|jsx|css)$'; then
  if ! ${CHECK_LINE}; then
    echo "t3-evidence: staged .tsx/.jsx/.css changes but no 'UI:' trailer in this commit message." >&2
    echo "  Add one line describing what the user sees change, for example:" >&2
    echo "    UI: Quick-action labels no longer wrap at 390px" >&2
    echo "    UI-Why: <reason>        UI-Surface: <route or component>   (optional)" >&2
    if [ "$T3_VISUAL_REQUIRE_CAPTION" = "1" ]; then
      echo "t3-evidence: T3_VISUAL_REQUIRE_CAPTION=1, refusing the commit." >&2
      exit 1
    fi
  fi
fi
`;

const HOOK_SCRIPT = `#!/bin/sh
# ${MARKER}
${HOOK_CHECK}exit 0
`;

export type HookInstallResult =
  | { readonly status: "installed" | "unchanged"; readonly path: string }
  | { readonly status: "refused"; readonly path: string; readonly reason: string };

const gitOut = (repo: string, args: ReadonlyArray<string>): string | null => {
  try {
    return NodeChildProcess.execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
};

/** Installs only into the default hooks dir when no foreign commit-msg hook is there; otherwise changes nothing. */
export function installCommitMsgHook(repo: string): HookInstallResult {
  const hooksPath = gitOut(repo, ["config", "--get", "core.hooksPath"]);
  const dir = NodePath.resolve(repo, gitOut(repo, ["rev-parse", "--git-path", "hooks"]) ?? "");
  const target = NodePath.join(dir, "commit-msg");
  if (hooksPath)
    return {
      status: "refused",
      path: target,
      reason: `core.hooksPath is set to ${hooksPath}; t3-evidence will not edit a managed hooks folder`,
    };
  const current = NodeFS.existsSync(target) ? NodeFS.readFileSync(target, "utf8") : null;
  if (current !== null && !current.includes(MARKER))
    return {
      status: "refused",
      path: target,
      reason: `${target} already exists and was not written by t3-evidence`,
    };
  if (current === HOOK_SCRIPT) return { status: "unchanged", path: target };
  NodeFS.mkdirSync(dir, { recursive: true });
  NodeFS.writeFileSync(target, HOOK_SCRIPT, { mode: 0o755 });
  NodeFS.chmodSync(target, 0o755);
  return { status: "installed", path: target };
}
