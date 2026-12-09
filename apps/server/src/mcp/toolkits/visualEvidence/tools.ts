import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as VisualDiffService from "../../../visualEvidence/VisualDiffService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ChangedStep = Schema.Struct({
  stepId: Schema.String,
  title: Schema.String,
  status: Schema.Literals(["Changed", "Added", "Removed", "MissingEvidence", "Incomparable"]),
  regions: Schema.Number,
  unexplainedRegions: Schema.Number,
  reason: Schema.optionalKey(Schema.String),
});

const VisualDiffReadTool = Tool.make("visual_diff_read", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext, VisualDiffService.VisualDiffService],
  description:
    "Summarize how a change looks different in the running UI, from captured evidence for two commits. Returns affected journeys, steps that changed, how many hunks link to rendered elements, and why the rest do not. `missing-bundles` means a commit has no capture yet.",
  parameters: Schema.Struct({
    cwd: Schema.String.annotate({ description: "Absolute path of the repository or worktree." }),
    base: Schema.String.annotate({ description: "Base commit, branch, or tag." }),
    head: Schema.optionalKey(
      Schema.String.annotate({ description: "Head commit, branch, or tag. Default HEAD." }),
    ),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["ready", "missing-bundles"]),
    missing: Schema.optionalKey(Schema.Struct({ base: Schema.Boolean, head: Schema.Boolean })),
    base: Schema.String,
    head: Schema.String,
    hunks: Schema.optionalKey(
      Schema.Struct({
        total: Schema.Number,
        linked: Schema.Number,
        unlinked: Schema.Number,
        unlinkedByReason: Schema.Record(Schema.String, Schema.Number),
      }),
    ),
    links: Schema.optionalKey(Schema.Number),
    journeys: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          journeyId: Schema.String,
          title: Schema.String,
          affected: Schema.Boolean,
          changedSteps: Schema.Array(ChangedStep),
        }),
      ),
    ),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const VisualEvidenceToolkit = Toolkit.make(VisualDiffReadTool);
