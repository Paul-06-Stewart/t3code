import { HunkId, VisualDiffStatus, type VisualBlobRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const blob = (n: number) => `sha256:${n.toString(16).padStart(64, "0")}`;
const sha = (n: number) => n.toString(16).padStart(40, "0");
const rect = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

const FIXTURE_IMAGE_WIDTH = 400;
const FIXTURE_IMAGE_HEIGHT = 300;

/** Every blob renders as a 400x300 SVG, so rect-to-percentage math is exact in a browser test. */
export function fixtureBlobUrl(ref: VisualBlobRef): string {
  const hue = Number.parseInt(ref.slice(-2), 16) * 30;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${FIXTURE_IMAGE_WIDTH}" height="${FIXTURE_IMAGE_HEIGHT}"><rect width="100%" height="100%" fill="hsl(${hue} 40% 85%)"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export const FIXTURE_HUNK_EXPLAINED = HunkId.make("hunk-role-select");
export const FIXTURE_REGION_EXPLAINED = "region-role-select";
export const FIXTURE_REGION_UNEXPLAINED = "region-footer";

const crop = (n: number, r: ReturnType<typeof rect>) => ({
  screenshot: blob(n),
  size: { width: FIXTURE_IMAGE_WIDTH, height: FIXTURE_IMAGE_HEIGHT },
  rect: r,
});

const span = (file: string, line: number) => ({
  file,
  startLine: line,
  col: 2,
  endLine: line + 8,
  openTagEndLine: line,
});

export const readyFixture = Schema.decodeSync(VisualDiffStatus)({
  _tag: "Ready",
  result: {
    base: sha(1),
    head: sha(2),
    patchDigest: "digest",
    journeys: [
      {
        journeyId: "profile",
        title: "Profile",
        affected: false,
        steps: [
          {
            _tag: "Unchanged",
            stepId: "profile-open",
            title: "Open profile",
            images: { base: blob(10), head: blob(10) },
          },
        ],
      },
      {
        journeyId: "invite",
        title: "Invite teammate",
        affected: true,
        steps: [
          {
            _tag: "Unchanged",
            stepId: "invite-open",
            title: "Open invite dialog",
            images: { base: blob(11), head: blob(11) },
          },
          {
            _tag: "Changed",
            stepId: "invite-fill",
            title: "Fill the form",
            images: { base: blob(12), head: blob(13) },
            regions: [
              {
                regionId: FIXTURE_REGION_EXPLAINED,
                kind: "added",
                baseRect: null,
                headRect: rect(40, 60, 200, 40),
                pixelShare: 0.042,
                hunkIds: [FIXTURE_HUNK_EXPLAINED],
                captions: [
                  {
                    commit: sha(3),
                    subject: "feat: role select",
                    ui: "Adds org role selector",
                    why: "Reduces drop-off",
                    surface: "/invite",
                  },
                ],
              },
              {
                regionId: FIXTURE_REGION_UNEXPLAINED,
                kind: "changed",
                baseRect: rect(0, 250, 400, 50),
                headRect: rect(0, 260, 400, 40),
                pixelShare: 0.011,
                hunkIds: [],
                captions: [],
              },
            ],
          },
          {
            _tag: "MissingEvidence",
            stepId: "invite-send",
            title: "Send invite",
            side: "base",
          },
        ],
      },
    ],
    hunks: [
      {
        hunkId: FIXTURE_HUNK_EXPLAINED,
        file: "src/invite/RoleSelect.tsx",
        side: "head",
        start: 10,
        end: 18,
        kind: "jsx",
      },
    ],
    links: [
      {
        hunkId: FIXTURE_HUNK_EXPLAINED,
        eid: "e1",
        side: "head",
        journeyId: "invite",
        stepId: "invite-fill",
        rect: rect(40, 60, 200, 40),
        confidence: 0.9,
        via: "build-stamp",
      },
    ],
    unlinkedHunks: [],
    surfaces: [
      {
        component: span("src/ui/Button.tsx", 4),
        states: [
          { state: "default", screenshot: blob(20), rect: rect(0, 0, 80, 30) },
          { state: "hover", screenshot: blob(21), rect: rect(0, 0, 80, 30) },
        ],
        appearances: [{ journeyId: "invite", stepId: "invite-fill", eids: ["e1", "e2"] }],
      },
      {
        component: span("src/ui/Button.tsx", 4),
        states: [
          { state: "default", screenshot: blob(22), rect: rect(0, 0, 80, 30) },
          { state: "hover", screenshot: blob(23), rect: rect(0, 0, 80, 30) },
        ],
        appearances: [{ journeyId: "invite", stepId: "invite-fill", eids: ["e1", "e2"] }],
      },
    ],
    elements: [
      {
        elementId: "head:src/invite/RoleSelect.tsx:10:2",
        tag: "select",
        names: ["Role"],
        source: span("src/invite/RoleSelect.tsx", 10),
        hunkIds: [FIXTURE_HUNK_EXPLAINED],
        states: [
          {
            states: ["default"],
            base: crop(12, rect(40, 60, 200, 40)),
            head: crop(13, rect(40, 60, 200, 40)),
            missing: null,
          },
          {
            states: ["hover", "focus"],
            base: null,
            head: crop(21, rect(0, 0, 400, 300)),
            missing: "base-not-captured",
          },
        ],
        sameStates: ["dark"],
        appearances: [
          {
            journeyId: "invite",
            stepId: "invite-fill",
            side: "head",
            route: "/invite",
            viewport: { width: 400, height: 300 },
            colorSchemes: ["light", "dark"],
            crop: crop(13, rect(40, 60, 200, 40)),
            instances: [rect(40, 60, 90, 40), rect(150, 60, 90, 40)],
          },
        ],
      },
    ],
    impacts: [],
  },
});

export const missingBundlesFixture = Schema.decodeSync(VisualDiffStatus)({
  _tag: "MissingBundles",
  base: false,
  head: true,
  captureCommand: "t3-visual capture --sha HEAD",
});
