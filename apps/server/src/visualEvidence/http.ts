import { AuthFilesystemReadScope, VisualBlobRef, type VisualDiffError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { authenticateMediaRequest } from "../auth/http.ts";
import { requestUrl } from "../requestUrl.ts";
import * as EvidenceStore from "./EvidenceStore.ts";
import { hasPngSignature } from "./visualPng.ts";

const VISUAL_EVIDENCE_BLOB_PATH = "/api/visual-evidence/blob";

const decodeRef = Schema.decodeUnknownOption(VisualBlobRef);

const failureStatus = (error: VisualDiffError): number => {
  switch (error.reason) {
    case "workspace-unknown":
    case "blob-not-found":
      return 404;
    case "evidence-too-large":
      return 413;
    case "git-failed":
    case "evidence-invalid":
      return 500;
  }
};

/** Content-addressed bytes, so a hit never changes and browsers may keep it for good. */
export const layer = HttpRouter.add(
  "GET",
  VISUAL_EVIDENCE_BLOB_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = requestUrl(request);
    if (Option.isNone(url)) return HttpServerResponse.text("Bad Request", { status: 400 });
    yield* authenticateMediaRequest(AuthFilesystemReadScope);
    const cwd = url.value.searchParams.get("cwd");
    const ref = decodeRef(url.value.searchParams.get("ref"));
    if (cwd === null || cwd === "" || Option.isNone(ref)) {
      return HttpServerResponse.text("Bad Request", { status: 400 });
    }
    const store = yield* EvidenceStore.EvidenceStore;
    return yield* Effect.gen(function* () {
      const evidence = yield* store.open(cwd);
      const etag = `"${ref.value.slice("sha256:".length)}"`;
      const headers = {
        "cache-control": "private, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
        etag,
      };
      if (request.headers["if-none-match"] === etag) {
        return HttpServerResponse.empty({ status: 304, headers });
      }
      const bytes = yield* evidence.readBlob(ref.value);
      return HttpServerResponse.uint8Array(bytes, {
        headers,
        contentType: hasPngSignature(bytes) ? "image/png" : "application/octet-stream",
      });
    }).pipe(
      Effect.catchTags({
        VisualDiffError: (error) =>
          Effect.succeed(HttpServerResponse.text(error.message, { status: failureStatus(error) })),
      }),
    );
  }),
);
