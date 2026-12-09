import * as Schema from "effect/Schema";
import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

const VISUAL_TEXT_MAX_LENGTH = 2048;
const VISUAL_PATH_MAX_LENGTH = 4096;

export const GitObjectSha = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
);
export type GitObjectSha = typeof GitObjectSha.Type;

/** Content address of an evidence blob (screenshot, ARIA tree, element index). */
export const VisualBlobRef = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/)).pipe(
  Schema.brand("VisualBlobRef"),
);
export type VisualBlobRef = typeof VisualBlobRef.Type;

export const JourneyId = TrimmedNonEmptyString.pipe(Schema.brand("JourneyId"));
export type JourneyId = typeof JourneyId.Type;
export const StepId = TrimmedNonEmptyString.pipe(Schema.brand("StepId"));
export type StepId = typeof StepId.Type;
export const ElementId = TrimmedNonEmptyString.pipe(Schema.brand("ElementId"));
export type ElementId = typeof ElementId.Type;
export const HunkId = TrimmedNonEmptyString.pipe(Schema.brand("HunkId"));
export type HunkId = typeof HunkId.Type;

const VisualText = Schema.String.check(Schema.isMaxLength(VISUAL_TEXT_MAX_LENGTH));
const RepoPath = TrimmedNonEmptyString.check(Schema.isMaxLength(VISUAL_PATH_MAX_LENGTH));

export const VisualRect = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  w: Schema.Number,
  h: Schema.Number,
});
export type VisualRect = typeof VisualRect.Type;

/** A JSX element's span in one commit's file, as stamped by the build-time loader. */
export const SourceSpan = Schema.Struct({
  file: RepoPath,
  startLine: NonNegativeInt,
  col: NonNegativeInt,
  endLine: NonNegativeInt,
  openTagEndLine: NonNegativeInt,
});
export type SourceSpan = typeof SourceSpan.Type;

export const SourceVia = Schema.Literals([
  "build-stamp",
  "call-stamp",
  "css-class",
  "runtime-network",
  "llm",
]);
export type SourceVia = typeof SourceVia.Type;

export const VisualStateName = Schema.Literals([
  "default",
  "hover",
  "focus",
  "active",
  "disabled",
  "error",
  "loading",
  "dark",
  "mobile",
]);
export type VisualStateName = typeof VisualStateName.Type;

export const ElementRecord = Schema.Struct({
  eid: ElementId,
  tag: TrimmedNonEmptyString,
  role: Schema.NullOr(VisualText),
  name: Schema.NullOr(VisualText),
  testId: Schema.NullOr(VisualText),
  rect: VisualRect,
  textHash: Schema.String,
  styleHash: Schema.String,
  source: Schema.NullOr(SourceSpan),
  /** Component call sites whose props reached this host element. */
  calls: Schema.Array(SourceSpan),
  classes: Schema.Array(Schema.String),
  dataKeys: Schema.Array(Schema.String),
});
export type ElementRecord = typeof ElementRecord.Type;

export const CapturedRequest = Schema.Struct({
  method: TrimmedNonEmptyString,
  path: VisualText,
  operation: Schema.NullOr(VisualText),
  responseKeys: Schema.Array(Schema.String),
});
export type CapturedRequest = typeof CapturedRequest.Type;

export const VisualViewport = Schema.Struct({ width: NonNegativeInt, height: NonNegativeInt });
export type VisualViewport = typeof VisualViewport.Type;

export const StepCapture = Schema.Struct({
  stepId: StepId,
  index: NonNegativeInt,
  title: VisualText,
  url: VisualText,
  viewport: VisualViewport,
  colorScheme: Schema.Literals(["light", "dark"]),
  state: Schema.NullOr(VisualStateName),
  screenshot: VisualBlobRef,
  /** sha256 of the decoded pixels, so identical renders compare without decoding. */
  pixelHash: Schema.String,
  aria: Schema.NullOr(VisualBlobRef),
  elements: VisualBlobRef,
  fixedRects: Schema.Array(VisualRect),
  requests: Schema.Array(CapturedRequest),
  /** Page regions whose pixels differed between two captures of this same step; diffs ignore them. */
  volatileRects: Schema.optional(Schema.Array(VisualRect)),
});
export type StepCapture = typeof StepCapture.Type;

export const JourneyRun = Schema.Struct({
  journeyId: JourneyId,
  title: VisualText,
  covers: Schema.Array(Schema.String),
  verdict: Schema.Literals(["pass", "fail", "error"]),
  steps: Schema.Array(StepCapture),
});
export type JourneyRun = typeof JourneyRun.Type;

/** Two bundles compare only when these match; webpack and Turbopack renders differ. */
export const BuildFingerprint = Schema.Struct({
  bundler: Schema.Literals(["webpack", "turbopack", "vite"]),
  mode: Schema.Literals(["dev", "prod"]),
  adapterVersion: TrimmedNonEmptyString,
  nodeVersion: TrimmedNonEmptyString,
});
export type BuildFingerprint = typeof BuildFingerprint.Type;

export const PrimitiveSurface = Schema.Struct({
  component: SourceSpan,
  states: Schema.Array(
    Schema.Struct({
      state: VisualStateName,
      screenshot: VisualBlobRef,
      rect: VisualRect,
    }),
  ),
  appearances: Schema.Array(
    Schema.Struct({ journeyId: JourneyId, stepId: StepId, eids: Schema.Array(ElementId) }),
  ),
});
export type PrimitiveSurface = typeof PrimitiveSurface.Type;

export const EvidenceBundle = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  repository: TrimmedNonEmptyString,
  sha: GitObjectSha,
  harnessDigest: Schema.String,
  build: BuildFingerprint,
  producer: Schema.Literals(["agent", "ci"]),
  capturedAt: Schema.String,
  journeys: Schema.Array(JourneyRun),
  surfaces: Schema.Array(PrimitiveSurface),
});
export type EvidenceBundle = typeof EvidenceBundle.Type;

export const HunkKind = Schema.Literals(["jsx", "css", "logic", "comment", "import"]);
export type HunkKind = typeof HunkKind.Type;

export const VisualHunk = Schema.Struct({
  hunkId: HunkId,
  file: RepoPath,
  side: Schema.Literals(["base", "head"]),
  start: NonNegativeInt,
  end: NonNegativeInt,
  kind: HunkKind,
});
export type VisualHunk = typeof VisualHunk.Type;

export const HunkLink = Schema.Struct({
  hunkId: HunkId,
  eid: ElementId,
  side: Schema.Literals(["base", "head"]),
  journeyId: JourneyId,
  stepId: StepId,
  rect: VisualRect,
  confidence: Schema.Number,
  via: SourceVia,
});
export type HunkLink = typeof HunkLink.Type;

export const UnlinkedReason = Schema.Literals([
  "file-not-rendered",
  "comment-only",
  "import-only",
  "state-not-reached",
  "no-prop-spread",
  "logic",
]);
export type UnlinkedReason = typeof UnlinkedReason.Type;

export const VisualCaption = Schema.Struct({
  commit: GitObjectSha,
  subject: VisualText,
  ui: Schema.NullOr(VisualText),
  why: Schema.NullOr(VisualText),
  surface: Schema.NullOr(VisualText),
});
export type VisualCaption = typeof VisualCaption.Type;

export const ChangedRegion = Schema.Struct({
  regionId: TrimmedNonEmptyString,
  kind: Schema.Literals(["added", "removed", "changed"]),
  baseRect: Schema.NullOr(VisualRect),
  headRect: Schema.NullOr(VisualRect),
  pixelShare: Schema.Number,
  /** Empty means no hunk explains the pixels: the UI shows it as unexplained. */
  hunkIds: Schema.Array(HunkId),
  captions: Schema.Array(VisualCaption),
});
export type ChangedRegion = typeof ChangedRegion.Type;

export const StepImages = Schema.Struct({
  base: Schema.NullOr(VisualBlobRef),
  head: Schema.NullOr(VisualBlobRef),
});
export type StepImages = typeof StepImages.Type;

export const StepDiff = Schema.Union([
  Schema.TaggedStruct("Unchanged", {
    stepId: StepId,
    title: VisualText,
    images: StepImages,
    volatile: Schema.optional(Schema.Array(VisualRect)),
  }),
  Schema.TaggedStruct("Changed", {
    stepId: StepId,
    title: VisualText,
    images: StepImages,
    regions: Schema.Array(ChangedRegion),
    volatile: Schema.optional(Schema.Array(VisualRect)),
  }),
  Schema.TaggedStruct("Added", { stepId: StepId, title: VisualText, images: StepImages }),
  Schema.TaggedStruct("Removed", { stepId: StepId, title: VisualText, images: StepImages }),
  Schema.TaggedStruct("MissingEvidence", {
    stepId: StepId,
    title: VisualText,
    side: Schema.Literals(["base", "head"]),
  }),
  Schema.TaggedStruct("Incomparable", { stepId: StepId, title: VisualText, reason: VisualText }),
]);
export type StepDiff = typeof StepDiff.Type;

export const JourneyDiff = Schema.Struct({
  journeyId: JourneyId,
  title: VisualText,
  affected: Schema.Boolean,
  steps: Schema.Array(StepDiff),
});
export type JourneyDiff = typeof JourneyDiff.Type;

export const BackendImpactSurface = Schema.Struct({
  role: Schema.Literals(["collects", "displays"]),
  journeyId: Schema.NullOr(JourneyId),
  stepId: Schema.NullOr(StepId),
  eid: Schema.NullOr(ElementId),
  confidence: Schema.Number,
  via: SourceVia,
  observed: Schema.Boolean,
  reason: VisualText,
});
export type BackendImpactSurface = typeof BackendImpactSurface.Type;

export const BackendImpact = Schema.Struct({
  hunkId: HunkId,
  symbol: VisualText,
  surfaces: Schema.Array(BackendImpactSurface),
});
export type BackendImpact = typeof BackendImpact.Type;

/** A rectangle of one screenshot. `size` is the whole screenshot's, so a client can crop without decoding. */
export const VisualCrop = Schema.Struct({
  screenshot: VisualBlobRef,
  size: VisualViewport,
  rect: VisualRect,
});
export type VisualCrop = typeof VisualCrop.Type;

export const ElementStateMissing = Schema.Literals([
  "base-not-captured",
  "base-not-rendered",
  "head-not-rendered",
]);
export type ElementStateMissing = typeof ElementStateMissing.Type;

/** States whose before and after crops are the same pair of pictures. */
export const ElementStateRow = Schema.Struct({
  states: Schema.Array(VisualStateName),
  base: Schema.NullOr(VisualCrop),
  head: Schema.NullOr(VisualCrop),
  missing: Schema.NullOr(ElementStateMissing),
});
export type ElementStateRow = typeof ElementStateRow.Type;

/** One route and viewport where the element renders; light and dark captures of it merge. */
export const ElementAppearance = Schema.Struct({
  journeyId: JourneyId,
  stepId: StepId,
  side: Schema.Literals(["base", "head"]),
  route: VisualText,
  viewport: VisualViewport,
  colorSchemes: Schema.Array(Schema.Literals(["light", "dark"])),
  crop: VisualCrop,
  /** Every instance on that page, in screenshot pixels, clipped to the screenshot. */
  instances: Schema.Array(VisualRect),
});
export type ElementAppearance = typeof ElementAppearance.Type;

/** One source element a hunk changed, with its rendered states and where it renders. */
export const ChangedElement = Schema.Struct({
  elementId: TrimmedNonEmptyString,
  tag: TrimmedNonEmptyString,
  names: Schema.Array(VisualText),
  source: SourceSpan,
  hunkIds: Schema.Array(HunkId),
  /** States where before and after differ, or one side has no capture. */
  states: Schema.Array(ElementStateRow),
  /** States whose before and after pixels are identical. */
  sameStates: Schema.Array(VisualStateName),
  appearances: Schema.Array(ElementAppearance),
});
export type ChangedElement = typeof ChangedElement.Type;

export const VisualDiffResult = Schema.Struct({
  base: GitObjectSha,
  head: GitObjectSha,
  patchDigest: Schema.String,
  journeys: Schema.Array(JourneyDiff),
  hunks: Schema.Array(VisualHunk),
  links: Schema.Array(HunkLink),
  unlinkedHunks: Schema.Array(Schema.Struct({ hunkId: HunkId, reason: UnlinkedReason })),
  surfaces: Schema.Array(PrimitiveSurface),
  elements: Schema.Array(ChangedElement),
  impacts: Schema.Array(BackendImpact),
});
export type VisualDiffResult = typeof VisualDiffResult.Type;

export const VisualDiffInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  base: GitObjectSha,
  head: GitObjectSha,
});
export type VisualDiffInput = typeof VisualDiffInput.Type;

/** Which two commits to compare. A pull request is resolved by the server from its refs. */
export const VisualDiffRange = Schema.Union([
  Schema.TaggedStruct("Commits", { base: GitObjectSha, head: GitObjectSha }),
  Schema.TaggedStruct("PullRequest", {
    baseBranch: TrimmedNonEmptyString,
    headBranch: TrimmedNonEmptyString,
    headSha: Schema.optional(TrimmedNonEmptyString),
    mergeCommitSha: Schema.optional(TrimmedNonEmptyString),
  }),
]);
export type VisualDiffRange = typeof VisualDiffRange.Type;

export const VisualDiffRequest = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  range: VisualDiffRange,
});
export type VisualDiffRequest = typeof VisualDiffRequest.Type;

export const VisualDiffStatus = Schema.Union([
  Schema.TaggedStruct("Ready", { result: VisualDiffResult }),
  Schema.TaggedStruct("MissingBundles", {
    base: Schema.Boolean,
    head: Schema.Boolean,
    captureCommand: Schema.NullOr(VisualText),
  }),
]);
export type VisualDiffStatus = typeof VisualDiffStatus.Type;

export class VisualDiffError extends Schema.TaggedError<VisualDiffError>()("VisualDiffError", {
  reason: Schema.Literals([
    "workspace-unknown",
    "git-failed",
    "evidence-invalid",
    "evidence-too-large",
    "blob-not-found",
  ]),
  cwd: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "workspace-unknown":
        return "The directory is not a registered workspace.";
      case "git-failed":
        return "Git could not read the requested commits.";
      case "evidence-invalid":
        return "Stored visual evidence is unreadable or does not match its schema.";
      case "evidence-too-large":
        return "Stored visual evidence exceeds the size limit.";
      case "blob-not-found":
        return "No stored evidence matches that reference.";
    }
  }
}
