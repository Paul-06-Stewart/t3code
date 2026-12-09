import { describe, expect, it } from "vite-plus/test";

import { createHunkLookup, hunkImpacts, logicImpacts } from "./visualDiffModel";
import { FIXTURE_HUNK_EMAIL, FIXTURE_HUNK_LOGIC, readyFixture } from "./visualDiffTestFixtures";

const result = readyFixture._tag === "Ready" ? readyFixture.result : null;

describe("hunkImpacts", () => {
  it("groups a logic hunk's surfaces into screens, observed first", () => {
    expect(hunkImpacts(result!)).toEqual([
      {
        hunkId: FIXTURE_HUNK_LOGIC,
        file: "src/db/schema.ts",
        symbol: "users.nickname",
        observed: 1,
        screens: [
          {
            journeyId: "profile",
            stepId: "profile-open",
            journeyTitle: "Profile",
            stepTitle: "Open profile",
            observed: true,
            elements: 1,
          },
          {
            journeyId: "invite",
            stepId: "invite-open",
            journeyTitle: "Invite teammate",
            stepTitle: "Open invite dialog",
            observed: false,
            elements: 0,
          },
        ],
      },
    ]);
  });

  it("keeps unlinked logic hunks with their reason", () => {
    const { linked, unlinked } = logicImpacts(result!);
    expect(linked.map((impact) => impact.hunkId)).toEqual([FIXTURE_HUNK_LOGIC]);
    expect(unlinked).toEqual([
      {
        hunkId: FIXTURE_HUNK_EMAIL,
        file: "src/server/mailer.ts",
        symbol: "sendWelcome.body",
        reason: "server-only-side-effect",
      },
    ]);
  });

  it("finds the impact for a hovered line in the changed file", () => {
    const lookup = createHunkLookup(result!);
    const hunkId = lookup.hunkAt("src/db/schema.ts", ["head"], 4);
    expect(hunkId).toBe(FIXTURE_HUNK_LOGIC);
    expect(lookup.impactOf(hunkId!)?.screens).toHaveLength(2);
    expect(lookup.impactOf(lookup.hunkAt("src/invite/RoleSelect.tsx", ["head"], 12)!)).toBeNull();
  });
});
