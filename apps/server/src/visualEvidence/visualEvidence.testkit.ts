// @effect-diagnostics nodeBuiltinImport:off - Test fixture builds real git repositories and evidence stores with Node built-ins.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import {
  ElementId,
  GitObjectSha,
  JourneyId,
  StepId,
  VisualBlobRef,
  type BuildFingerprint,
  type ElementRecord,
  type EvidenceBundle,
  type StepCapture,
  type VisualRect,
} from "@t3tools/contracts";

export type Rgba = readonly [number, number, number, number];

export const encodePng = (
  width: number,
  height: number,
  pixel: (x: number, y: number) => Rgba,
): Uint8Array => {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      raw.set(pixel(x, y), y * (stride + 1) + 1 + x * 4);
    }
  }
  const chunk = (type: string, body: Uint8Array) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, "latin1");
    out.set(body, 8);
    out.writeUInt32BE(NodeZlib.crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", NodeZlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

export const WHITE: Rgba = [255, 255, 255, 255];

export const inRect = (x: number, y: number, rect: VisualRect) =>
  x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;

export const element = (
  eid: string,
  rect: VisualRect,
  source: { file: string; startLine: number; endLine: number } | null,
  classes: ReadonlyArray<string> = [],
): ElementRecord => ({
  eid: ElementId.make(eid),
  tag: "div",
  role: null,
  name: null,
  testId: null,
  rect,
  textHash: "t",
  styleHash: "s",
  source:
    source === null
      ? null
      : {
          file: source.file,
          startLine: source.startLine,
          col: 0,
          endLine: source.endLine,
          openTagEndLine: source.startLine,
        },
  calls: [],
  classes,
  dataKeys: [],
});

export const BUILD: BuildFingerprint = {
  bundler: "webpack",
  mode: "prod",
  adapterVersion: "1",
  nodeVersion: "26",
};

const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

/** Writes the capture CLI's store layout: content-addressed blobs and one bundle per commit. */
export const makeEvidenceWriter = (storeDir: string) => {
  const putBlob = (bytes: Uint8Array): VisualBlobRef => {
    const hex = sha256(bytes);
    const dir = NodePath.join(storeDir, "blobs", hex.slice(0, 2));
    NodeFS.mkdirSync(dir, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(dir, hex), bytes);
    return VisualBlobRef.make(`sha256:${hex}`);
  };
  const step = (input: {
    stepId: string;
    title?: string;
    png: Uint8Array;
    elements: ReadonlyArray<ElementRecord>;
    index: number;
  }): StepCapture => ({
    stepId: StepId.make(input.stepId),
    index: input.index,
    title: input.title ?? input.stepId,
    url: "/",
    viewport: { width: 120, height: 80 },
    colorScheme: "light",
    state: null,
    screenshot: putBlob(input.png),
    pixelHash: sha256(input.png),
    aria: null,
    elements: putBlob(
      NodeZlib.gzipSync(input.elements.map((record) => JSON.stringify(record)).join("\n")),
    ),
    fixedRects: [],
    requests: [],
  });
  const putBundle = (input: {
    sha: string;
    build?: BuildFingerprint | undefined;
    journeys: ReadonlyArray<{
      journeyId: string;
      title?: string;
      steps: ReadonlyArray<StepCapture>;
    }>;
  }) => {
    const bundle: EvidenceBundle = {
      schemaVersion: 1,
      repository: "fixture",
      sha: GitObjectSha.make(input.sha),
      harnessDigest: "h",
      build: input.build ?? BUILD,
      producer: "agent",
      capturedAt: "2026-01-01T00:00:00.000Z",
      journeys: input.journeys.map((journey) => ({
        journeyId: JourneyId.make(journey.journeyId),
        title: journey.title ?? journey.journeyId,
        covers: [],
        verdict: "pass",
        steps: journey.steps,
      })),
      surfaces: [],
    };
    NodeFS.mkdirSync(NodePath.join(storeDir, "bundles"), { recursive: true });
    const target = NodePath.join(storeDir, "bundles", `${input.sha}.json`);
    NodeFS.writeFileSync(`${target}.tmp`, JSON.stringify(bundle));
    NodeFS.renameSync(`${target}.tmp`, target);
  };
  return { putBlob, step, putBundle };
};

export const git = (cwd: string, ...args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  }).trim();

export const initRepo = (cwd: string) => {
  git(cwd, "init", "-q", "-b", "main");
  git(cwd, "config", "commit.gpgsign", "false");
};

export const commitAll = (cwd: string, message: string): string => {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
};
