import type { VisualBlobRef } from "@t3tools/contracts";

export interface VisualBlobUrlInput {
  readonly httpBaseUrl: string;
  readonly cwd: string;
  /** Set for bearer and DPoP connections, whose `<img>` requests carry no cookie. */
  readonly wsTicket: string | null;
}

/** The only place that knows the evidence blob route and its query parameters. */
export function visualBlobUrl(input: VisualBlobUrlInput, ref: VisualBlobRef): string {
  const url = new URL("/api/visual-evidence/blob", input.httpBaseUrl);
  url.searchParams.set("cwd", input.cwd);
  url.searchParams.set("ref", ref);
  if (input.wsTicket !== null) url.searchParams.set("wsTicket", input.wsTicket);
  return url.toString();
}
