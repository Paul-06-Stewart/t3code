import {
  GitObjectSha,
  JourneyId,
  StepId,
  VisualDiffError,
  type ChangedRegion,
  type HunkId,
  type HunkLink,
  type JourneyDiff,
  type PrimitiveSurface,
  type StepCapture,
  type StepDiff,
  type VisualBlobRef,
  type VisualCaption,
  type VisualDiffInput,
  type VisualDiffRequest,
  type VisualDiffResult,
  type VisualDiffStatus,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as CommitCaptions from "./CommitCaptions.ts";
import * as EvidenceStore from "./EvidenceStore.ts";
import {
  collectChangedElements,
  finalizeChangedElement,
  type StateDraft,
  type StepPair,
} from "./changedElements.ts";
import {
  buildIncomparableReason,
  buildStepElementIndex,
  clipRect,
  compareStepCaptures,
  cropsEqual,
  cssClassTokens,
  cssTokenKey,
  diffScreens,
  explainRegions,
  explainUnlinked,
  isJourneyAffected,
  linkBlocksInStep,
  parseCssRules,
  parsePatch,
  toVisualHunk,
  type ChangeBlock,
  type ImageSize,
  type Side,
  type StepElementIndex,
} from "./visualDiffCore.ts";
import { decodePng, pngSize, type PngImage } from "./visualPng.ts";

const isGitObjectSha = Schema.is(GitObjectSha);
const RESULT_CACHE_LIMIT = 16;
const PATCH_OUTPUT_LIMIT = 32 * 1024 * 1024;
const SOURCE_OUTPUT_LIMIT = 4 * 1024 * 1024;
const ELEMENT_LOAD_CONCURRENCY = 8;

export class VisualDiffService extends Context.Service<
  VisualDiffService,
  {
    readonly get: (input: VisualDiffInput) => Effect.Effect<VisualDiffStatus, VisualDiffError>;
    /** Resolves a commit range or pull request to the pair of commits that has evidence, then diffs it. */
    readonly getRange: (
      request: VisualDiffRequest,
    ) => Effect.Effect<VisualDiffStatus, VisualDiffError>;
    /** Resolves a branch, tag, or abbreviated sha to the full commit sha. */
    readonly resolveRevision: (input: {
      readonly cwd: string;
      readonly rev: string;
    }) => Effect.Effect<GitObjectSha, VisualDiffError>;
  }
>()("t3/visualEvidence/VisualDiffService") {}

type Bundle = EvidenceStore.StoredBundle["bundle"];

const stepsOf = (bundle: Bundle | undefined, journeyId: string) =>
  bundle?.journeys.find((journey) => journey.journeyId === journeyId)?.steps ?? [];

/** @public */
export const make = Effect.gen(function* () {
  const digest = yield* Digest.Digest;
  const digestPatch = (patch: string) =>
    digest.digestHex(Digest.sha256, new TextEncoder().encode(patch)).pipe(Effect.orDie);
  const store = yield* EvidenceStore.EvidenceStore;
  const captions = yield* CommitCaptions.CommitCaptions;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const results = new Map<string, VisualDiffStatus>();

  const gitText = Effect.fn("VisualDiffService.git")(function* (
    cwd: string,
    operation: string,
    args: ReadonlyArray<string>,
    maxOutputBytes: number,
  ) {
    return yield* git
      .execute({ operation, cwd, args, maxOutputBytes, timeoutMs: 60_000, allowNonZeroExit: true })
      .pipe(Effect.mapError((cause) => new VisualDiffError({ reason: "git-failed", cwd, cause })));
  });

  const sourceAt = Effect.fn("VisualDiffService.sourceAt")(function* (
    cwd: string,
    sha: string,
    file: string,
  ) {
    const out = yield* gitText(
      cwd,
      "VisualDiffService.show",
      ["show", `${sha}:${file}`],
      SOURCE_OUTPUT_LIMIT,
    ).pipe(Effect.orElseSucceed(() => null));
    return out === null || out.exitCode !== 0 ? null : out.stdout;
  });

  const cssTokensFor = Effect.fn("VisualDiffService.cssTokens")(function* (
    input: VisualDiffInput,
    blocks: ReadonlyArray<ChangeBlock>,
  ) {
    const tokens = new Map<string, ReadonlyArray<string>>();
    for (const block of blocks) {
      if (block.kind !== "css") continue;
      for (const side of ["base", "head"] as const) {
        const range = side === "head" ? block.head : block.base;
        if (range === null) continue;
        const file = side === "head" ? block.file : block.baseFile;
        const source = yield* sourceAt(input.cwd, side === "head" ? input.head : input.base, file);
        if (source === null) continue;
        tokens.set(cssTokenKey(block.hunkId, side), cssClassTokens(parseCssRules(source), range));
      }
    }
    return tokens;
  });

  const loadIndexes = Effect.fn("VisualDiffService.loadIndexes")(function* (
    evidence: EvidenceStore.EvidenceHandle,
    refs: ReadonlyArray<VisualBlobRef>,
  ) {
    const unique = [...new Set(refs)];
    const loaded = yield* Effect.forEach(
      unique,
      (ref) =>
        evidence.readElements(ref).pipe(
          Effect.map(buildStepElementIndex),
          Effect.orElseSucceed(() => buildStepElementIndex([])),
          Effect.map((index) => [ref, index] as const),
        ),
      { concurrency: ELEMENT_LOAD_CONCURRENCY },
    );
    return new Map<VisualBlobRef, StepElementIndex>(loaded);
  });

  const decode = (evidence: EvidenceStore.EvidenceHandle, ref: VisualBlobRef) =>
    evidence
      .readBlob(ref)
      .pipe(
        Effect.flatMap((bytes) =>
          Effect.tryPromise({ try: () => decodePng(bytes), catch: () => null }),
        ),
      );

  const diffPixels = Effect.fn("VisualDiffService.diffPixels")(function* (
    evidence: EvidenceStore.EvidenceHandle,
    base: StepCapture,
    head: StepCapture,
    links: ReadonlyArray<HunkLink>,
  ): Effect.fn.Return<StepDiff> {
    const images = { base: base.screenshot, head: head.screenshot };
    const read = (side: Side, capture: StepCapture) =>
      decode(evidence, capture.screenshot).pipe(
        Effect.map((image): { ok: true; image: PngImage } => ({ ok: true, image })),
        Effect.catchTags({
          VisualDiffError: () =>
            Effect.succeed({ ok: false as const, reason: "missing" as const, side }),
        }),
        Effect.orElseSucceed(() => ({ ok: false as const, reason: "undecodable" as const, side })),
      );
    const [baseRead, headRead] = yield* Effect.all([read("base", base), read("head", head)]);
    if (!baseRead.ok) {
      return baseRead.reason === "missing"
        ? { _tag: "MissingEvidence", stepId: head.stepId, title: head.title, side: "base" }
        : {
            _tag: "Incomparable",
            stepId: head.stepId,
            title: head.title,
            reason: "A screenshot could not be decoded.",
          };
    }
    if (!headRead.ok) {
      return headRead.reason === "missing"
        ? { _tag: "MissingEvidence", stepId: head.stepId, title: head.title, side: "head" }
        : {
            _tag: "Incomparable",
            stepId: head.stepId,
            title: head.title,
            reason: "A screenshot could not be decoded.",
          };
    }
    const volatileRects = [...(base.volatileRects ?? []), ...(head.volatileRects ?? [])];
    const volatile = volatileRects.length > 0 ? { volatile: volatileRects } : {};
    const diff = yield* Effect.sync(() =>
      diffScreens(baseRead.image, headRead.image, volatileRects),
    );
    if (diff.identical) {
      return { _tag: "Unchanged", stepId: head.stepId, title: head.title, images, ...volatile };
    }
    return {
      _tag: "Changed",
      stepId: head.stepId,
      title: head.title,
      images,
      regions: explainRegions(head.stepId, diff, links),
      ...volatile,
    };
  });

  const changedElementsFor = Effect.fn("VisualDiffService.changedElements")(function* (input: {
    readonly evidence: EvidenceStore.EvidenceHandle;
    readonly blocks: ReadonlyArray<ChangeBlock>;
    readonly links: ReadonlyArray<HunkLink>;
    readonly steps: ReadonlyArray<StepPair>;
    readonly indexOf: (capture: StepCapture) => StepElementIndex | undefined;
    readonly sizeOf: (ref: VisualBlobRef) => Effect.Effect<ImageSize | undefined>;
    readonly headSurfaces: ReadonlyArray<PrimitiveSurface>;
    readonly baseSurfaces: ReadonlyArray<PrimitiveSurface>;
  }) {
    const files = new Set(input.blocks.flatMap((block) => [block.file, block.baseFile]));
    const relevant = (surfaces: ReadonlyArray<PrimitiveSurface>) =>
      surfaces.filter((surface) => files.has(surface.component.file));
    const headSurfaces = relevant(input.headSurfaces);
    const baseSurfaces = relevant(input.baseSurfaces);
    const sized = new Map<VisualBlobRef, ImageSize | undefined>();
    const linkedSteps = new Set(
      input.links.map((link) => `${link.side}:${link.journeyId}/${link.stepId}`),
    );
    const refs = new Set<VisualBlobRef>();
    for (const step of input.steps) {
      for (const side of ["base", "head"] as const) {
        const capture = side === "head" ? step.head : step.base;
        if (capture !== undefined && linkedSteps.has(`${side}:${step.journeyId}/${step.stepId}`))
          refs.add(capture.screenshot);
      }
    }
    for (const surface of [...headSurfaces, ...baseSurfaces])
      for (const state of surface.states) refs.add(state.screenshot);
    for (const ref of refs) sized.set(ref, yield* input.sizeOf(ref));

    const drafts = collectChangedElements({
      blocks: input.blocks,
      links: input.links,
      steps: input.steps,
      indexOf: input.indexOf,
      sizeOf: (ref) => sized.get(ref),
      headSurfaces,
      baseSurfaces,
    });
    const decoded = new Map<VisualBlobRef, PngImage | null>();
    const image = Effect.fn("VisualDiffService.cropImage")(function* (ref: VisualBlobRef) {
      if (decoded.has(ref)) return decoded.get(ref) ?? null;
      const value = yield* decode(input.evidence, ref).pipe(Effect.orElseSucceed(() => null));
      decoded.set(ref, value);
      return value;
    });
    const same = new Map<StateDraft, boolean>();
    for (const draft of drafts) {
      for (const state of draft.states) {
        if (state.base === null || state.head === null) continue;
        const [base, head] = [
          yield* image(state.base.screenshot),
          yield* image(state.head.screenshot),
        ];
        same.set(
          state,
          base !== null &&
            head !== null &&
            cropsEqual(base, state.base.rect, head, state.head.rect),
        );
      }
    }
    return drafts.map((draft) =>
      finalizeChangedElement(draft, (state) => same.get(state) === true),
    );
  });

  const compute = Effect.fn("VisualDiffService.compute")(function* (
    input: VisualDiffInput,
    evidence: EvidenceStore.EvidenceHandle,
    baseBundle: Bundle,
    headBundle: Bundle,
    patch: string,
  ) {
    const blocks = parsePatch(patch);
    const incomparable = buildIncomparableReason(baseBundle.build, headBundle.build);
    const cssTokens = yield* cssTokensFor(input, blocks);
    const refs = [baseBundle, headBundle].flatMap((bundle) =>
      bundle.journeys.flatMap((journey) => journey.steps.map((step) => step.elements)),
    );
    const indexes = yield* loadIndexes(evidence, refs);
    const renderedFiles = new Set<string>();
    for (const index of indexes.values())
      for (const file of index.spansByFile.keys()) renderedFiles.add(file);

    const journeyIds = [
      ...new Set(
        [...headBundle.journeys, ...baseBundle.journeys].map((journey) => journey.journeyId),
      ),
    ];
    const sizes = new Map<VisualBlobRef, ImageSize | undefined>();
    const sizeOf = Effect.fn("VisualDiffService.sizeOf")(function* (ref: VisualBlobRef) {
      if (sizes.has(ref)) return sizes.get(ref);
      const size = yield* evidence.readBlob(ref).pipe(
        Effect.map((bytes) => pngSize(bytes) ?? undefined),
        Effect.orElseSucceed(() => undefined),
      );
      sizes.set(ref, size);
      return size;
    });
    const clipLinks = Effect.fn("VisualDiffService.clipLinks")(function* (
      links: ReadonlyArray<HunkLink>,
      capture: StepCapture,
    ) {
      if (links.length === 0) return links;
      const size = yield* sizeOf(capture.screenshot);
      if (size === undefined) return [];
      return links.flatMap((link) => {
        const rect = clipRect(link.rect, size);
        return rect === null ? [] : [{ ...link, rect }];
      });
    });
    const pairs: StepPair[] = [];
    const allLinks: HunkLink[] = [];
    const journeys: JourneyDiff[] = [];
    for (const journeyId of journeyIds) {
      const headJourney = headBundle.journeys.find((journey) => journey.journeyId === journeyId);
      const baseJourney = baseBundle.journeys.find((journey) => journey.journeyId === journeyId);
      const headSteps = stepsOf(headBundle, journeyId);
      const baseSteps = stepsOf(baseBundle, journeyId);
      const stepIds = [
        ...new Set([...headSteps, ...baseSteps].map((step) => step.stepId as string)),
      ];
      const steps: StepDiff[] = [];
      for (const rawStepId of stepIds) {
        const stepId = StepId.make(rawStepId);
        const baseStep = baseSteps.find((step) => step.stepId === stepId);
        const headStep = headSteps.find((step) => step.stepId === stepId);
        const locator = { journeyId: JourneyId.make(journeyId), stepId };
        const stepLinks: HunkLink[] = [];
        for (const [side, capture] of [
          ["base", baseStep],
          ["head", headStep],
        ] as const) {
          const index = capture === undefined ? undefined : indexes.get(capture.elements);
          if (capture === undefined || index === undefined) continue;
          stepLinks.push(
            ...(yield* clipLinks(
              linkBlocksInStep({ blocks, side, index, locator, cssTokens }),
              capture,
            )),
          );
        }
        pairs.push({ ...locator, base: baseStep, head: headStep });
        allLinks.push(...stepLinks);
        const comparison = compareStepCaptures({
          stepId,
          base: baseStep,
          head: headStep,
          incomparable,
        });
        steps.push(
          comparison._tag === "Resolved"
            ? comparison.diff
            : yield* diffPixels(evidence, comparison.base, comparison.head, stepLinks),
        );
        yield* Effect.yieldNow;
      }
      journeys.push({
        journeyId: JourneyId.make(journeyId),
        title: headJourney?.title ?? baseJourney?.title ?? journeyId,
        affected: isJourneyAffected(steps),
        steps,
      });
    }

    const explaining = new Set<HunkId>();
    for (const journey of journeys) {
      for (const step of journey.steps) {
        if (step._tag !== "Changed") continue;
        for (const region of step.regions)
          for (const hunkId of region.hunkIds) explaining.add(hunkId);
      }
    }
    const captionsByHunk = yield* captions
      .forBlocks({
        cwd: input.cwd,
        base: input.base,
        head: input.head,
        blocks: blocks.filter((block) => explaining.has(block.hunkId)),
      })
      .pipe(Effect.orElseSucceed(() => new Map<HunkId, ReadonlyArray<VisualCaption>>()));
    const withCaptions = (region: ChangedRegion): ChangedRegion => {
      const unique = new Map<string, VisualCaption>();
      for (const hunkId of region.hunkIds) {
        for (const caption of captionsByHunk.get(hunkId) ?? []) unique.set(caption.commit, caption);
      }
      return { ...region, captions: [...unique.values()] };
    };
    const captioned = journeys.map((journey): JourneyDiff => ({
      ...journey,
      steps: journey.steps.map((step) =>
        step._tag === "Changed" ? { ...step, regions: step.regions.map(withCaptions) } : step,
      ),
    }));

    const elements = yield* changedElementsFor({
      evidence,
      blocks,
      links: allLinks,
      steps: pairs,
      indexOf: (capture) => indexes.get(capture.elements),
      sizeOf,
      headSurfaces: headBundle.surfaces,
      baseSurfaces: baseBundle.surfaces,
    });

    return {
      base: input.base,
      head: input.head,
      patchDigest: yield* digestPatch(patch),
      journeys: captioned,
      hunks: blocks.map(toVisualHunk),
      links: allLinks,
      unlinkedHunks: explainUnlinked(blocks, allLinks, renderedFiles),
      surfaces: headBundle.surfaces,
      elements,
      impacts: [],
    } satisfies VisualDiffResult;
  });

  const get = Effect.fn("VisualDiffService.get")(function* (input: VisualDiffInput) {
    const evidence = yield* store.open(input.cwd);
    const [baseStored, headStored] = yield* Effect.all([
      evidence.readBundle(input.base),
      evidence.readBundle(input.head),
    ]);
    if (Option.isNone(baseStored) || Option.isNone(headStored)) {
      return {
        _tag: "MissingBundles",
        base: Option.isNone(baseStored),
        head: Option.isNone(headStored),
        captureCommand: null,
      } satisfies VisualDiffStatus;
    }
    const diff = yield* gitText(
      input.cwd,
      "VisualDiffService.diff",
      ["diff", "--no-color", "--no-ext-diff", "--find-renames", "-U0", input.base, input.head],
      PATCH_OUTPUT_LIMIT,
    );
    if (diff.exitCode !== 0)
      return yield* new VisualDiffError({ reason: "git-failed", cwd: input.cwd });
    const key = [
      input.cwd,
      input.base,
      input.head,
      yield* digestPatch(diff.stdout),
      baseStored.value.stamp,
      headStored.value.stamp,
    ].join("|");
    const cached = results.get(key);
    if (cached !== undefined) {
      results.delete(key);
      results.set(key, cached);
      return cached;
    }
    const result = yield* compute(
      input,
      evidence,
      baseStored.value.bundle,
      headStored.value.bundle,
      diff.stdout,
    );
    const status: VisualDiffStatus = { _tag: "Ready", result };
    results.set(key, status);
    if (results.size > RESULT_CACHE_LIMIT) {
      const oldest = results.keys().next();
      if (oldest.done !== true) results.delete(oldest.value);
    }
    return status;
  });

  const resolveRevision = Effect.fn("VisualDiffService.resolveRevision")(function* (input: {
    readonly cwd: string;
    readonly rev: string;
  }) {
    yield* store.open(input.cwd);
    const out = yield* gitText(
      input.cwd,
      "VisualDiffService.resolveRevision",
      ["rev-parse", "--verify", "--end-of-options", `${input.rev}^{commit}`],
      4096,
    );
    const sha = out.stdout.trim();
    if (out.exitCode !== 0 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
      return yield* new VisualDiffError({ reason: "git-failed", cwd: input.cwd });
    }
    return GitObjectSha.make(sha);
  });

  const mergeBaseOf = Effect.fn("VisualDiffService.mergeBaseOf")(function* (
    cwd: string,
    head: string,
    ref: string,
  ) {
    const out = yield* gitText(
      cwd,
      "VisualDiffService.mergeBase",
      ["merge-base", "--end-of-options", head, ref],
      4096,
    );
    const sha = out.stdout.trim();
    return out.exitCode === 0 && isGitObjectSha(sha)
      ? Option.some(sha)
      : Option.none<GitObjectSha>();
  });

  const mergeBase = Effect.fn("VisualDiffService.mergeBase")(function* (
    cwd: string,
    head: string,
    branch: string,
  ) {
    for (const ref of [`origin/${branch}`, branch]) {
      const sha = yield* mergeBaseOf(cwd, head, ref);
      if (Option.isSome(sha)) return sha;
    }
    return Option.none<GitObjectSha>();
  });

  const pullRequestCandidates = Effect.fn("VisualDiffService.pullRequestCandidates")(function* (
    cwd: string,
    range: Extract<VisualDiffRequest["range"], { _tag: "PullRequest" }>,
  ) {
    const candidates: Array<{ base: GitObjectSha; head: GitObjectSha }> = [];
    const push = (base: Option.Option<GitObjectSha>, head: Option.Option<GitObjectSha>) => {
      if (Option.isNone(base) || Option.isNone(head) || base.value === head.value) return;
      if (candidates.some((c) => c.base === base.value && c.head === head.value)) return;
      candidates.push({ base: base.value, head: head.value });
    };
    const resolve = (rev: string) => resolveRevision({ cwd, rev }).pipe(Effect.option);
    const head = yield* resolve(range.headSha ?? range.headBranch);
    if (range.mergeCommitSha !== undefined) {
      const mergeHead = yield* resolve(range.mergeCommitSha);
      const firstParent = yield* resolve(`${range.mergeCommitSha}^1`);
      push(firstParent, mergeHead);
      if (Option.isSome(head) && Option.isSome(firstParent))
        push(yield* mergeBaseOf(cwd, head.value, firstParent.value), head);
    }
    if (Option.isSome(head)) push(yield* mergeBase(cwd, head.value, range.baseBranch), head);
    return candidates;
  });

  const getRange = Effect.fn("VisualDiffService.getRange")(function* (request: VisualDiffRequest) {
    const { cwd, range } = request;
    if (range._tag === "Commits") return yield* get({ cwd, base: range.base, head: range.head });
    const candidates = yield* pullRequestCandidates(cwd, range);
    let first: VisualDiffStatus | undefined;
    for (const candidate of candidates) {
      const status = yield* get({ cwd, ...candidate });
      if (status._tag === "Ready") return status;
      first ??= status;
    }
    return (
      first ??
      ({
        _tag: "MissingBundles",
        base: true,
        head: true,
        captureCommand: null,
      } satisfies VisualDiffStatus)
    );
  });

  return VisualDiffService.of({ get, getRange, resolveRevision });
});

export const layer = Layer.effect(VisualDiffService, make).pipe(
  Layer.provideMerge(CommitCaptions.layer),
  Layer.provideMerge(EvidenceStore.layer),
);
