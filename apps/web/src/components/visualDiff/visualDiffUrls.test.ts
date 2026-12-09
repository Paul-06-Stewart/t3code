import { VisualBlobRef } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { visualBlobUrl } from "./visualDiffUrls";

const ref = VisualBlobRef.make(`sha256:${"a".repeat(64)}`);

describe("visualBlobUrl", () => {
  it("carries the media ticket for a cookieless connection", () => {
    const url = new URL(
      visualBlobUrl({ httpBaseUrl: "https://remote.test/", cwd: "/repo", wsTicket: "ticket" }, ref),
    );
    expect(url.pathname).toBe("/api/visual-evidence/blob");
    expect(url.searchParams.get("cwd")).toBe("/repo");
    expect(url.searchParams.get("ref")).toBe(ref);
    expect(url.searchParams.get("wsTicket")).toBe("ticket");
  });

  it("adds no ticket for a cookie connection", () => {
    const url = new URL(
      visualBlobUrl({ httpBaseUrl: "http://localhost:3773/", cwd: "/repo", wsTicket: null }, ref),
    );
    expect(url.searchParams.has("wsTicket")).toBe(false);
  });
});
