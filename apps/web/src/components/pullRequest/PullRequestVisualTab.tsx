import type { EnvironmentId, PullRequestDetail, VisualBlobRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { VisualDiffPanel } from "~/components/visualDiff/VisualDiffPanel";
import { useVisualBlobAccess } from "~/components/visualDiff/visualBlobAccess";
import { visualBlobUrl } from "~/components/visualDiff/visualDiffUrls";
import { Spinner } from "~/components/ui/spinner";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { useVisualDiffQuery } from "~/components/visualDiff/useVisualDiffResult";

function VisualTabMessage(props: { readonly children: React.ReactNode }) {
  return (
    <div
      role="status"
      data-workspace-focus-default
      tabIndex={-1}
      className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground outline-none"
    >
      {props.children}
    </div>
  );
}

function PullRequestVisualTab(props: {
  readonly environmentId: EnvironmentId;
  readonly detail: PullRequestDetail;
}) {
  const gt = useGT();
  const { detail, environmentId } = props;
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const access = useVisualBlobAccess(environmentId);
  const query = useVisualDiffQuery(environmentId, detail);

  if (query.data === null) {
    return query.error === null ? (
      <VisualTabMessage>
        <Spinner aria-label={gt`Loading visual diff`} />
      </VisualTabMessage>
    ) : (
      <VisualTabMessage>{query.error}</VisualTabMessage>
    );
  }
  if (httpBaseUrl === null) {
    return (
      <VisualTabMessage>
        <T>This environment has no HTTP address, so screenshots cannot load.</T>
      </VisualTabMessage>
    );
  }
  if (access === null) {
    return (
      <VisualTabMessage>
        <Spinner aria-label={gt`Loading visual diff`} />
      </VisualTabMessage>
    );
  }
  const resolveBlobUrl = (ref: VisualBlobRef) =>
    visualBlobUrl(
      { httpBaseUrl: access.httpBaseUrl, cwd: detail.workspaceRoot, wsTicket: access.wsTicket },
      ref,
    );
  return <VisualDiffPanel status={query.data} resolveBlobUrl={resolveBlobUrl} />;
}

export default PullRequestVisualTab;
