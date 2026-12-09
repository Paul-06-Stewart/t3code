// @effect-diagnostics nodeBuiltinImport:off - Test fixture builds real git repositories and evidence stores with Node built-ins.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { GitObjectSha, type VisualDiffResult, type VisualDiffStatus } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as VisualDiffService from "./VisualDiffService.ts";
import {
  BUILD,
  WHITE,
  commitAll,
  element,
  encodePng,
  git,
  inRect,
  type Rgba,
  initRepo,
  makeEvidenceWriter,
} from "./visualEvidence.testkit.ts";

const layer = VisualDiffService.layer.pipe(
  Layer.provideMerge(
    Layer.succeed(
      KnownWorkspaces.KnownWorkspaces,
      KnownWorkspaces.KnownWorkspaces.of({
        contains: () => Effect.succeed(true),
        assertContains: () => Effect.void,
      }),
    ),
  ),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-visual-diff-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const CARD = ["export function Card() {", "  return (", "    <h1>Old</h1>", "  );", "}", ""].join(
  "\n",
);

const PAINT = { x: 24, y: 24, w: 40, h: 24 };
const plain = () => encodePng(120, 80, () => WHITE);
const painted = () => encodePng(120, 80, (x, y) => (inRect(x, y, PAINT) ? [0, 0, 0, 255] : WHITE));

interface Repo {
  readonly cwd: string;
  readonly base: GitObjectSha;
  readonly head: GitObjectSha;
  readonly store: string;
}

const makeRepo = (): Repo => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vd-service-"));
  initRepo(cwd);
  NodeFS.mkdirSync(NodePath.join(cwd, "src"));
  NodeFS.writeFileSync(NodePath.join(cwd, "src/Card.tsx"), CARD);
  const base = commitAll(cwd, "Add card");
  NodeFS.writeFileSync(NodePath.join(cwd, "src/Card.tsx"), CARD.replace("Old", "New"));
  NodeFS.writeFileSync(NodePath.join(cwd, "src/unused.tsx"), "export const a = <b>1</b>;\n");
  commitAll(cwd, "Retitle card\n\nUI: Heading reads New\nUI-Why: the old copy was stale");
  NodeFS.appendFileSync(NodePath.join(cwd, "src/Card.tsx"), "// trailing note\n");
  const head = commitAll(cwd, "Note");
  return {
    cwd,
    base: GitObjectSha.make(base),
    head: GitObjectSha.make(head),
    store: NodePath.join(cwd, git(cwd, "rev-parse", "--git-common-dir"), "t3-visual"),
  };
};

const writeBundles = (
  repo: Repo,
  options: { readonly headBuild?: typeof BUILD; readonly head: boolean },
) => {
  const writer = makeEvidenceWriter(repo.store);
  const source = { file: "src/Card.tsx", startLine: 3, endLine: 3 };
  const card = element("card", PAINT, source);
  const baseSteps = [
    writer.step({ stepId: "s1", index: 0, png: plain(), elements: [card] }),
    writer.step({ stepId: "s2", index: 1, png: plain(), elements: [card] }),
  ];
  writer.putBundle({ sha: repo.base, journeys: [{ journeyId: "j1", steps: baseSteps }] });
  if (!options.head) return;
  const headSteps = [
    writer.step({ stepId: "s1", index: 0, png: painted(), elements: [card] }),
    writer.step({ stepId: "s2", index: 1, png: plain(), elements: [card] }),
    writer.step({ stepId: "s3", index: 2, png: plain(), elements: [] }),
  ];
  writer.putBundle({
    sha: repo.head,
    build: options.headBuild,
    journeys: [{ journeyId: "j1", steps: headSteps }],
  });
};

const withRepo = <A, E, R>(use: (repo: Repo) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(Effect.sync(makeRepo), use, (repo) =>
    Effect.sync(() => NodeFS.rmSync(repo.cwd, { recursive: true, force: true })),
  );

const ready = (status: VisualDiffStatus): VisualDiffResult => {
  assert.strictEqual(status._tag, "Ready");
  if (status._tag !== "Ready") throw new Error("not ready");
  return status.result;
};

describe("VisualDiffService", () => {
  it.effect("diffs a fixture bundle pair and explains the changed region", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        writeBundles(repo, { head: true });
        const service = yield* VisualDiffService.VisualDiffService;
        const result = ready(
          yield* service.get({ cwd: repo.cwd, base: repo.base, head: repo.head }),
        );
        const steps = result.journeys[0]?.steps ?? [];
        assert.deepStrictEqual(
          steps.map((step) => [step.stepId, step._tag]),
          [
            ["s1", "Changed"],
            ["s2", "Unchanged"],
            ["s3", "Added"],
          ],
        );
        assert.isTrue(result.journeys[0]?.affected);
        const changed = steps[0];
        assert.strictEqual(changed?._tag, "Changed");
        if (changed?._tag !== "Changed") return;
        assert.strictEqual(changed.regions.length, 1);
        const region = changed.regions[0];
        assert.strictEqual(region?.hunkIds.length, 1);
        assert.strictEqual(region?.captions[0]?.subject, "Retitle card");
        assert.strictEqual(region?.captions[0]?.ui, "Heading reads New");
        assert.strictEqual(region?.captions[0]?.why, "the old copy was stale");
      }).pipe(Effect.provide(layer)),
    ),
  );

  it.effect("lists the unrendered-file hunk and the comment hunk as unlinked", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        writeBundles(repo, { head: true });
        const service = yield* VisualDiffService.VisualDiffService;
        const result = ready(
          yield* service.get({ cwd: repo.cwd, base: repo.base, head: repo.head }),
        );
        const reasonByFile = new Map(
          result.unlinkedHunks.map((entry) => [
            result.hunks.find((hunk) => hunk.hunkId === entry.hunkId)?.file,
            entry.reason,
          ]),
        );
        assert.strictEqual(reasonByFile.get("src/unused.tsx"), "file-not-rendered");
        const comment = result.hunks.find((hunk) => hunk.kind === "comment");
        assert.isDefined(comment);
        assert.isTrue(
          result.unlinkedHunks.some(
            (entry) => entry.hunkId === comment?.hunkId && entry.reason === "comment-only",
          ),
        );
        assert.isFalse(result.links.some((link) => link.hunkId === comment?.hunkId));
      }).pipe(Effect.provide(layer)),
    ),
  );

  it.effect("reports which bundles are missing", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        writeBundles(repo, { head: false });
        const service = yield* VisualDiffService.VisualDiffService;
        const status = yield* service.get({ cwd: repo.cwd, base: repo.base, head: repo.head });
        assert.strictEqual(status._tag, "MissingBundles");
        if (status._tag !== "MissingBundles") return;
        assert.isFalse(status.base);
        assert.isTrue(status.head);
      }).pipe(Effect.provide(layer)),
    ),
  );

  it.effect("calls every step Incomparable when the bundlers differ", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        writeBundles(repo, { head: true, headBuild: { ...BUILD, bundler: "vite" } });
        const service = yield* VisualDiffService.VisualDiffService;
        const result = ready(
          yield* service.get({ cwd: repo.cwd, base: repo.base, head: repo.head }),
        );
        const tags = result.journeys[0]?.steps.map((step) => step._tag);
        assert.deepStrictEqual(tags, ["Incomparable", "Incomparable", "Added"]);
      }).pipe(Effect.provide(layer)),
    ),
  );

  it.effect("serves a repeated request from the cache and recomputes after a bundle changes", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        writeBundles(repo, { head: true });
        const service = yield* VisualDiffService.VisualDiffService;
        const input = { cwd: repo.cwd, base: repo.base, head: repo.head };
        const first = yield* service.get(input);
        const second = yield* service.get(input);
        assert.strictEqual(second, first);
        writeBundles(repo, { head: true, headBuild: { ...BUILD, mode: "dev" } });
        const third = ready(yield* service.get(input));
        assert.strictEqual(third.journeys[0]?.steps[0]?._tag, "Incomparable");
      }).pipe(Effect.provide(layer)),
    ),
  );

  it.effect(
    "resolves a pull request's branches to the merge base and head that have evidence",
    () =>
      withRepo((repo) =>
        Effect.gen(function* () {
          writeBundles(repo, { head: true });
          git(repo.cwd, "branch", "feature", repo.head);
          git(repo.cwd, "reset", "-q", "--hard", repo.base);
          git(repo.cwd, "commit", "-q", "--allow-empty", "-m", "Unrelated main commit");
          const service = yield* VisualDiffService.VisualDiffService;
          const status = yield* service.getRange({
            cwd: repo.cwd,
            range: { _tag: "PullRequest", baseBranch: "main", headBranch: "feature" },
          });
          const result = ready(status);
          assert.strictEqual(result.base, repo.base);
          assert.strictEqual(result.head, repo.head);
          const missing = yield* service.getRange({
            cwd: repo.cwd,
            range: { _tag: "PullRequest", baseBranch: "main", headBranch: "main" },
          });
          assert.strictEqual(missing._tag, "MissingBundles");
        }).pipe(Effect.provide(layer)),
      ),
  );

  it.effect(
    "resolves a pull request merged with a merge commit to its branch point, not head against head",
    () =>
      withRepo((repo) =>
        Effect.gen(function* () {
          writeBundles(repo, { head: true });
          git(repo.cwd, "branch", "feature", repo.head);
          git(repo.cwd, "reset", "-q", "--hard", repo.base);
          git(repo.cwd, "commit", "-q", "--allow-empty", "-m", "Unrelated main commit");
          git(repo.cwd, "merge", "-q", "--no-ff", "-m", "Merge feature", "feature");
          const mergeCommitSha = git(repo.cwd, "rev-parse", "HEAD");
          const service = yield* VisualDiffService.VisualDiffService;
          const result = ready(
            yield* service.getRange({
              cwd: repo.cwd,
              range: {
                _tag: "PullRequest",
                baseBranch: "main",
                headBranch: "feature",
                headSha: repo.head,
                mergeCommitSha: GitObjectSha.make(mergeCommitSha),
              },
            }),
          );
          assert.strictEqual(result.base, repo.base);
          assert.strictEqual(result.head, repo.head);
        }).pipe(Effect.provide(layer)),
      ),
  );

  it.effect("calls a step whose banner was removed Changed with a removed region", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const rowColor = (id: number) => [id % 251, (id * 7) % 251, 90, 255] as const;
        const baseIds = Array.from({ length: 80 }, (_, i) => i);
        const headIds = [...baseIds.slice(0, 10), ...baseIds.slice(34)];
        const writer = makeEvidenceWriter(repo.store);
        const png = (ids: ReadonlyArray<number>) =>
          encodePng(120, ids.length, (_, y) => rowColor(ids[y]!));
        writer.putBundle({
          sha: repo.base,
          journeys: [
            {
              journeyId: "j1",
              steps: [writer.step({ stepId: "s1", index: 0, png: png(baseIds), elements: [] })],
            },
          ],
        });
        writer.putBundle({
          sha: repo.head,
          journeys: [
            {
              journeyId: "j1",
              steps: [writer.step({ stepId: "s1", index: 0, png: png(headIds), elements: [] })],
            },
          ],
        });
        const service = yield* VisualDiffService.VisualDiffService;
        const result = ready(
          yield* service.get({ cwd: repo.cwd, base: repo.base, head: repo.head }),
        );
        const step = result.journeys[0]?.steps[0];
        assert.strictEqual(step?._tag, "Changed");
        assert.isTrue(result.journeys[0]?.affected);
        if (step?._tag !== "Changed") return;
        assert.deepStrictEqual(
          step.regions.map((region) => region.kind),
          ["removed"],
        );
      }).pipe(Effect.provide(layer)),
    ),
  );

  it.effect("reports a change inside a volatile region as Changed", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const writer = makeEvidenceWriter(repo.store);
        const volatileRects = [{ x: 0, y: 0, w: 120, h: 80 }];
        const capture = (sha: string, color: Rgba) =>
          writer.putBundle({
            sha,
            journeys: [
              {
                journeyId: "j1",
                steps: [
                  {
                    ...writer.step({
                      stepId: "s1",
                      index: 0,
                      png: encodePng(120, 80, () => color),
                      elements: [],
                    }),
                    volatileRects,
                  },
                ],
              },
            ],
          });
        capture(repo.base, [255, 255, 255, 255]);
        capture(repo.head, [0, 0, 0, 255]);
        const service = yield* VisualDiffService.VisualDiffService;
        const result = ready(
          yield* service.get({ cwd: repo.cwd, base: repo.base, head: repo.head }),
        );
        assert.strictEqual(result.journeys[0]?.steps[0]?._tag, "Changed");
      }).pipe(Effect.provide(layer)),
    ),
  );

  it.effect("clips links to the screenshot and groups instances into one changed element", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const writer = makeEvidenceWriter(repo.store);
        const source = { file: "src/Card.tsx", startLine: 3, endLine: 3 };
        const records = [
          element("inside", PAINT, source),
          element("overflowing", { x: 100, y: 30, w: 60, h: 20 }, source),
          element("offscreen", { x: 200, y: 30, w: 40, h: 20 }, source),
        ];
        writer.putBundle({
          sha: repo.base,
          journeys: [
            {
              journeyId: "j1",
              steps: [writer.step({ stepId: "s1", index: 0, png: plain(), elements: records })],
            },
          ],
        });
        writer.putBundle({
          sha: repo.head,
          journeys: [
            {
              journeyId: "j1",
              steps: [writer.step({ stepId: "s1", index: 0, png: painted(), elements: records })],
            },
          ],
        });
        const service = yield* VisualDiffService.VisualDiffService;
        const result = ready(
          yield* service.get({ cwd: repo.cwd, base: repo.base, head: repo.head }),
        );
        assert.isFalse(result.links.some((link) => link.eid === "offscreen"));
        for (const link of result.links) {
          assert.isAtLeast(link.rect.x, 0);
          assert.isAtMost(link.rect.x + link.rect.w, 120);
          assert.isAtMost(link.rect.y + link.rect.h, 80);
        }
        assert.deepStrictEqual(result.links.find((link) => link.eid === "overflowing")?.rect, {
          x: 100,
          y: 30,
          w: 20,
          h: 20,
        });
        assert.strictEqual(result.elements.length, 1);
        const changed = result.elements[0];
        assert.strictEqual(changed?.source.startLine, 3);
        assert.deepStrictEqual(
          changed?.states.map((row) => row.states),
          [["default"]],
        );
        assert.isNotNull(changed?.states[0]?.base ?? null);
        assert.isNotNull(changed?.states[0]?.head ?? null);
        assert.deepStrictEqual(changed?.sameStates, []);
        assert.deepStrictEqual(
          changed?.appearances.map((appearance) => [
            appearance.stepId,
            appearance.instances.length,
          ]),
          [["s1", 2]],
        );
      }).pipe(Effect.provide(layer)),
    ),
  );

  it.effect("collapses states whose before and after pixels match", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const writer = makeEvidenceWriter(repo.store);
        const card = element("card", PAINT, { file: "src/Card.tsx", startLine: 3, endLine: 3 });
        const steps = (png: () => Uint8Array) => [
          writer.step({ stepId: "light", index: 0, png: png(), elements: [card] }),
          {
            ...writer.step({ stepId: "dark", index: 1, png: plain(), elements: [card] }),
            colorScheme: "dark" as const,
          },
        ];
        writer.putBundle({ sha: repo.base, journeys: [{ journeyId: "j1", steps: steps(plain) }] });
        writer.putBundle({
          sha: repo.head,
          journeys: [{ journeyId: "j1", steps: steps(painted) }],
        });
        const service = yield* VisualDiffService.VisualDiffService;
        const result = ready(
          yield* service.get({ cwd: repo.cwd, base: repo.base, head: repo.head }),
        );
        const changed = result.elements[0];
        assert.deepStrictEqual(
          changed?.states.map((row) => row.states),
          [["default"]],
        );
        assert.deepStrictEqual(changed?.sameStates, ["dark"]);
      }).pipe(Effect.provide(layer)),
    ),
  );
});
