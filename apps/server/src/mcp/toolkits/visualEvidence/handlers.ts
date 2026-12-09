import { OrchestratorMcpFailure, type VisualDiffError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as VisualDiffService from "../../../visualEvidence/VisualDiffService.ts";
import { summarizeVisualDiff } from "../../../visualEvidence/visualDiffCore.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { VisualEvidenceToolkit } from "./tools.ts";

const failure = (error: VisualDiffError) =>
  new OrchestratorMcpFailure({
    code:
      error.reason === "workspace-unknown" || error.reason === "git-failed"
        ? "invalid_request"
        : "orchestration_error",
    message: error.message,
  });

export const layer = McpToolAccess.toLayer(VisualEvidenceToolkit, {
  visual_diff_read: McpToolAccess.reads(({ cwd, base, head }) =>
    Effect.gen(function* () {
      const visualDiff = yield* VisualDiffService.VisualDiffService;
      const [baseSha, headSha] = yield* Effect.all([
        visualDiff.resolveRevision({ cwd, rev: base }),
        visualDiff.resolveRevision({ cwd, rev: head ?? "HEAD" }),
      ]);
      const status = yield* visualDiff.get({ cwd, base: baseSha, head: headSha });
      if (status._tag === "MissingBundles") {
        return {
          status: "missing-bundles" as const,
          missing: { base: status.base, head: status.head },
          base: baseSha,
          head: headSha,
        };
      }
      const { hunks, links, journeys } = summarizeVisualDiff(status.result);
      return { status: "ready" as const, base: baseSha, head: headSha, hunks, links, journeys };
    }).pipe(Effect.catchTags({ VisualDiffError: (error) => Effect.fail(failure(error)) })),
  ),
});
