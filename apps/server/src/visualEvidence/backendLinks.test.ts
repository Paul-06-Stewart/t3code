// @effect-diagnostics nodeBuiltinImport:off - Test fixture builds a real git repository with Node built-ins.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import {
  JourneyId,
  StepId,
  type BackendImpact,
  type ElementRecord,
  type VisualHunk,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { linkBackendFromGit } from "./backendLinkSources.ts";
import type { BackendLinkOracle, LinkableScreen } from "./backendLinks.ts";
import { entryOf, routeMatches } from "./backendModules.ts";
import { parsePatch, toVisualHunk } from "./visualDiffCore.ts";
import { commitAll, element, git, initRepo } from "./visualEvidence.testkit.ts";

const write = (cwd: string, file: string, text: string) => {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(cwd, file)), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(cwd, file), text);
};

const BASE_FILES: Record<string, string> = {
  "tsconfig.json":
    '{\n  // aliases\n  "compilerOptions": { "paths": { "@/*": ["./src/*"] } },\n}\n',
  "README.md": "# Fixture\n",
  "src/db/schema.ts": ["export const users = {", '  email: text("email"),', "};", ""].join("\n"),
  "src/server/profile.ts": [
    'import { users } from "@/db/schema";',
    "",
    "export function getProfile() {",
    "  return { email: users.email };",
    "}",
    "",
  ].join("\n"),
  "src/app/api/profile/route.ts": [
    'import { getProfile } from "../../../server/profile";',
    "",
    "export async function GET() {",
    "  return Response.json(getProfile());",
    "}",
    "",
  ].join("\n"),
  "src/app/api/export/route.ts": [
    "export async function GET() {",
    '  return new Response("csv");',
    "}",
    "",
  ].join("\n"),
  "src/components/profile-card.tsx": [
    '"use client";',
    "export function ProfileCard() {",
    '  const data = useFetch("/api/profile");',
    "  return <p>{data.email}</p>;",
    "}",
    "",
  ].join("\n"),
  "src/app/(main)/profile/page.tsx": [
    'import { ProfileCard } from "@/components/profile-card";',
    "export default function Page() {",
    "  return <ProfileCard />;",
    "}",
    "",
  ].join("\n"),
  "src/components/settings-form.tsx": [
    'import { users } from "@/db/schema";',
    "export function SettingsForm() {",
    "  return <input name={String(users.email)} />;",
    "}",
    "",
  ].join("\n"),
  "src/app/settings/page.tsx": [
    'import { SettingsForm } from "@/components/settings-form";',
    "export default function Page() {",
    "  return <SettingsForm />;",
    "}",
    "",
  ].join("\n"),
  "src/app/about/page.tsx": "export default function Page() {\n  return <h1>About</h1>;\n}\n",
  "src/lib/orphan.ts": "export function orphanHelper() {\n  return 1;\n}\n",
  "tests/profile.test.ts": 'import { getProfile } from "../src/server/profile";\ngetProfile();\n',
};

const HEAD_EDITS: Record<string, string> = {
  "src/db/schema.ts": [
    "export const users = {",
    '  email: text("email"),',
    '  nickname: text("nickname"),',
    "};",
    "",
  ].join("\n"),
  "src/server/profile.ts": [
    'import { users } from "@/db/schema";',
    "",
    "export function getProfile() {",
    "  return { email: users.email, nickname: users.nickname };",
    "}",
    "",
  ].join("\n"),
  "src/components/settings-form.tsx": [
    'import { users } from "@/db/schema";',
    "export function SettingsForm() {",
    "  return <input name={String(users.nickname)} />;",
    "}",
    "",
  ].join("\n"),
  "src/app/api/export/route.ts": [
    "export async function GET() {",
    '  return new Response("csv;v2");',
    "}",
    "",
  ].join("\n"),
  "src/lib/orphan.ts": "export function orphanHelper() {\n  return 2;\n}\n",
  "README.md": "# Fixture app\n",
  "tests/profile.test.ts":
    'import { getProfile } from "../src/server/profile";\ngetProfile();\ngetProfile();\n',
};

const withTag = (record: ElementRecord, tag: string, role: string | null): ElementRecord => ({
  ...record,
  tag,
  role,
});

const screen = (
  journey: string,
  path: string,
  elements: ReadonlyArray<ElementRecord>,
  requests: LinkableScreen["requests"] = [],
): LinkableScreen => ({
  journeyId: JourneyId.make(journey),
  stepId: StepId.make("1440x900-light"),
  path,
  requests,
  elements,
});

const SCREENS: ReadonlyArray<LinkableScreen> = [
  screen(
    "profile",
    "/profile",
    [
      element(
        "p1",
        { x: 10, y: 10, w: 200, h: 40 },
        {
          file: "src/components/profile-card.tsx",
          startLine: 4,
          endLine: 4,
        },
      ),
    ],
    [{ method: "GET", path: "/api/profile", operation: null, responseKeys: ["email"] }],
  ),
  screen("settings", "/settings", [
    withTag(
      element(
        "s1",
        { x: 0, y: 0, w: 300, h: 30 },
        {
          file: "src/components/settings-form.tsx",
          startLine: 3,
          endLine: 3,
        },
      ),
      "input",
      "textbox",
    ),
  ]),
  screen("about", "/about", [
    element(
      "a1",
      { x: 0, y: 0, w: 100, h: 20 },
      {
        file: "src/app/about/page.tsx",
        startLine: 2,
        endLine: 2,
      },
    ),
  ]),
];

const makeFixture = () => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-backend-links-"));
  initRepo(cwd);
  for (const [file, text] of Object.entries(BASE_FILES)) write(cwd, file, text);
  const base = commitAll(cwd, "base");
  for (const [file, text] of Object.entries(HEAD_EDITS)) write(cwd, file, text);
  const head = commitAll(cwd, "head");
  return { cwd, base, head };
};

const runLinker = (
  fixture: { cwd: string; base: string; head: string },
  oracle?: BackendLinkOracle,
) => {
  const patch = git(fixture.cwd, "diff", "--no-color", "-U0", fixture.base, fixture.head);
  const blocks = parsePatch(patch);
  const run = (args: ReadonlyArray<string>, _limit: number, stdin?: string) =>
    Effect.sync(() => {
      try {
        return NodeChildProcess.execFileSync("git", [...args], {
          cwd: fixture.cwd,
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
          ...(stdin === undefined ? {} : { input: stdin }),
        });
      } catch {
        return null;
      }
    });
  return linkBackendFromGit({
    base: fixture.base,
    head: fixture.head,
    blocks,
    screens: SCREENS,
    run,
    ...(oracle === undefined ? {} : { oracle }),
  }).pipe(Effect.map((impacts) => ({ impacts, hunks: blocks.map(toVisualHunk) })));
};

const impactFor = (
  result: { impacts: ReadonlyArray<BackendImpact>; hunks: ReadonlyArray<VisualHunk> },
  file: string,
) => {
  const hunk = result.hunks.find((each) => each.file === file);
  assert.isDefined(hunk);
  const impact = result.impacts.find((each) => each.hunkId === hunk!.hunkId);
  assert.isDefined(impact);
  return impact!;
};

const screensOf = (impact: BackendImpact): ReadonlyArray<string | null> =>
  [...new Set(impact.surfaces.map((surface) => surface.journeyId))].toSorted();

describe("backend links", () => {
  it.effect(
    "links a new ORM field to the screen that collects it and the screen that shows it",
    () =>
      Effect.gen(function* () {
        const result = yield* runLinker(makeFixture());
        const schema = impactFor(result, "src/db/schema.ts");
        assert.deepStrictEqual(screensOf(schema), ["profile", "settings"]);
        assert.strictEqual(schema.symbol, "users.nickname");
        const collects = schema.surfaces.find((surface) => surface.eid === "s1");
        assert.strictEqual(collects?.role, "collects");
        const shows = schema.surfaces.find((surface) => surface.eid === "p1");
        assert.strictEqual(shows?.role, "displays");
        assert.strictEqual(shows?.observed, true);
        assert.strictEqual(shows?.via, "runtime-network");
        const settingsScreen = schema.surfaces.find(
          (surface) => surface.journeyId === "settings" && surface.eid === null,
        );
        assert.deepStrictEqual(settingsScreen?.chain, [
          "src/db/schema.ts",
          "src/components/settings-form.tsx",
          "src/app/settings/page.tsx",
        ]);
      }),
  );

  it.effect(
    "links a server function through its route handler to the screen that requests it",
    () =>
      Effect.gen(function* () {
        const result = yield* runLinker(makeFixture());
        const profile = impactFor(result, "src/server/profile.ts");
        assert.deepStrictEqual(screensOf(profile), ["profile"]);
        assert.isTrue(profile.entries?.some((entry) => entry.route === "/api/profile"));
      }),
  );

  it.effect("gives every unlinked logic hunk a reason", () =>
    Effect.gen(function* () {
      const result = yield* runLinker(makeFixture());
      assert.strictEqual(impactFor(result, "README.md").unlinked, "not-app-code");
      assert.strictEqual(impactFor(result, "tests/profile.test.ts").unlinked, "test-only");
      assert.strictEqual(impactFor(result, "src/lib/orphan.ts").unlinked, "no-endpoint-reached");
      const exported = impactFor(result, "src/app/api/export/route.ts");
      assert.strictEqual(exported.unlinked, "no-step-calls-endpoint");
      assert.deepStrictEqual(exported.surfaces, []);
      const logic = result.hunks.filter((hunk) => hunk.kind === "logic");
      for (const hunk of logic) {
        const impact = result.impacts.find((each) => each.hunkId === hunk.hunkId);
        assert.isTrue(
          impact !== undefined && (impact.surfaces.length > 0 || impact.unlinked !== undefined),
        );
      }
    }),
  );
});

describe("llm tier", () => {
  it.effect("asks the oracle only for a hunk the import graph cannot place", () =>
    Effect.gen(function* () {
      const asked: string[] = [];
      const oracle: BackendLinkOracle = {
        suggest: ({ file }) => {
          asked.push(file);
          return [{ file: "src/app/about/page.tsx", confidence: 0.4 }];
        },
      };
      const result = yield* runLinker(makeFixture(), oracle);
      assert.deepStrictEqual(asked, ["src/lib/orphan.ts"]);
      const orphan = impactFor(result, "src/lib/orphan.ts");
      assert.deepStrictEqual(screensOf(orphan), ["about"]);
      assert.isTrue(orphan.surfaces.every((surface) => surface.via === "llm"));
    }),
  );
});

describe("routes", () => {
  it("maps app router files to their routes and skips private folders", () => {
    assert.deepStrictEqual(entryOf("src/app/(main)/profile/page.tsx"), {
      kind: "page",
      file: "src/app/(main)/profile/page.tsx",
      route: "/profile",
    });
    assert.strictEqual(entryOf("src/app/api/x/[id]/route.ts")?.route, "/api/x/[id]");
    assert.strictEqual(entryOf("src/app/invest/_components/page.tsx"), null);
    assert.strictEqual(entryOf("src/app/layout.tsx")?.kind, "layout");
  });

  it("matches dynamic and catch-all segments", () => {
    assert.isTrue(routeMatches("/invest/[id]", "/invest/42", false));
    assert.isFalse(routeMatches("/invest/[id]", "/invest", false));
    assert.isTrue(routeMatches("/api/auth/[...all]", "/api/auth/sign-in/email", false));
    assert.isTrue(routeMatches("/", "/invest/account", true));
    assert.isFalse(routeMatches("/", "/invest", false));
  });
});
