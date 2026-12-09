import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { EvidenceBundle } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const decodeBundle = Schema.decodeUnknownSync(EvidenceBundle);

export interface EvidenceStore {
  readonly root: string;
}

/** `<git-common-dir>/t3-visual`, shared by every worktree of the repository; `VD_STORE_ROOT` overrides it. */
export function openStore(repo: string): EvidenceStore {
  const override = process.env.VD_STORE_ROOT;
  if (override) return { root: NodePath.resolve(override) };
  const common = NodeChildProcess.execFileSync(
    "git",
    ["-C", repo, "rev-parse", "--git-common-dir"],
    {
      encoding: "utf8",
    },
  ).trim();
  return { root: NodePath.join(NodePath.resolve(repo, common), "t3-visual") };
}

function writeAtomic(file: string, bytes: Uint8Array | string): void {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  NodeFS.writeFileSync(tmp, bytes);
  NodeFS.renameSync(tmp, file);
}

export function blobPath(store: EvidenceStore, hex: string): string {
  return NodePath.join(store.root, "blobs", hex.slice(0, 2), hex);
}

/** Stores raw bytes under their sha256 and returns the `sha256:<hex>` ref. */
export function putBlob(store: EvidenceStore, bytes: Uint8Array): string {
  const hex = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  const file = blobPath(store, hex);
  if (!NodeFS.existsSync(file)) writeAtomic(file, bytes);
  return `sha256:${hex}`;
}

export function bundlePath(store: EvidenceStore, sha: string): string {
  return NodePath.join(store.root, "bundles", `${sha}.json`);
}

/** Decodes against the contracts schema first, so an invalid bundle never reaches the store. */
export function writeBundle(store: EvidenceStore, bundle: unknown): EvidenceBundle {
  const decoded = decodeBundle(bundle);
  writeAtomic(bundlePath(store, decoded.sha), `${JSON.stringify(bundle)}\n`);
  return decoded;
}

export function readBundle(store: EvidenceStore, sha: string): EvidenceBundle | null {
  const file = bundlePath(store, sha);
  if (!NodeFS.existsSync(file)) return null;
  return decodeBundle(JSON.parse(NodeFS.readFileSync(file, "utf8")));
}
