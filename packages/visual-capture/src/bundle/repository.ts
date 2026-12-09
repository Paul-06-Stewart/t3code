import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export function repositoryName(repo: string): string {
  try {
    const url = NodeChildProcess.execFileSync("git", ["-C", repo, "remote", "get-url", "origin"], {
      encoding: "utf8",
    }).trim();
    const match = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(url);
    if (match) return match[1]!;
  } catch {}
  return NodePath.basename(NodeFS.realpathSync.native(repo));
}
