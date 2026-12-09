import type {
  EnvironmentId,
  PullRequestDetail,
  VisualDiffRequest,
  VisualDiffResult,
} from "@t3tools/contracts";

import { useEnvironmentQuery } from "~/state/query";
import { visualDiffEnvironment } from "~/state/visualDiff";

type PullRequestRefs = Pick<
  PullRequestDetail,
  "workspaceRoot" | "baseBranch" | "headBranch" | "headSha" | "mergeCommitSha"
>;

function pullRequestVisualDiffRequest(detail: PullRequestRefs): VisualDiffRequest {
  return {
    cwd: detail.workspaceRoot,
    range: {
      _tag: "PullRequest",
      baseBranch: detail.baseBranch,
      headBranch: detail.headBranch,
      ...(detail.headSha === undefined ? {} : { headSha: detail.headSha }),
      ...(detail.mergeCommitSha === undefined ? {} : { mergeCommitSha: detail.mergeCommitSha }),
    },
  };
}

export function useVisualDiffQuery(environmentId: EnvironmentId, detail: PullRequestRefs) {
  return useEnvironmentQuery(
    visualDiffEnvironment.get({ environmentId, input: pullRequestVisualDiffRequest(detail) }),
  );
}

/** The ready visual diff of a pull request's base and head, or null while unavailable. */
export function useVisualDiffResult(
  environmentId: EnvironmentId,
  detail: PullRequestRefs,
): VisualDiffResult | null {
  const query = useVisualDiffQuery(environmentId, detail);
  return query.data?._tag === "Ready" ? query.data.result : null;
}
