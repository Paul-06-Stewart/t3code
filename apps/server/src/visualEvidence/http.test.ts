import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { VisualBlobRef } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { HttpRouter } from "effect/http";

import * as ServerConfig from "../config.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EvidenceStore from "./EvidenceStore.ts";
import * as VisualEvidenceHttp from "./http.ts";
import { WHITE, encodePng } from "./visualEvidence.testkit.ts";

const png = encodePng(1, 1, () => WHITE);
const ref = VisualBlobRef.make(`sha256:${"a".repeat(64)}`);

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(
    Layer.effect(
      ServerConfig.ServerConfig,
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        return { ...config, desktopBootstrapToken: "desktop-bootstrap-token" };
      }),
    ).pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-visual-http-test-" })),
    ),
  ),
);

const layerEvidenceStore = Layer.mock(EvidenceStore.EvidenceStore)({
  open: () =>
    Effect.succeed({
      readBundle: () => Effect.succeedNone,
      readBlob: () => Effect.succeed(png),
      readElements: () => Effect.succeed([]),
    }),
});

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "visual evidence blob route",
  (it) => {
    it.effect("serves a cookieless bearer client by media ticket and refuses it without", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const exchanged = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          "desktop-bootstrap-token",
          ["filesystem:read"],
          { deviceType: "desktop", os: "macOS", browser: "Chrome", ipAddress: "192.168.1.23" },
        );
        const session = yield* sessions.verify(exchanged.access_token);
        const media = yield* serverAuth.issueWebSocketTicket(session, { use: "media" });
        const context = yield* Effect.context<
          EnvironmentAuth.EnvironmentAuth | SessionStore.SessionStore
        >();
        const { handler, dispose } = HttpRouter.toWebHandler(
          VisualEvidenceHttp.layer.pipe(
            Layer.provideMerge(layerEvidenceStore),
            Layer.provideMerge(Layer.succeedContext(context)),
          ),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(dispose));
        const blobUrl = (ticket: string | null) => {
          const url = new URL("http://t3.test/api/visual-evidence/blob");
          url.searchParams.set("cwd", "/repo");
          url.searchParams.set("ref", ref);
          if (ticket !== null) url.searchParams.set("wsTicket", ticket);
          return url.toString();
        };

        const ticketed = yield* Effect.promise(() =>
          handler(new Request(blobUrl(Redacted.value(media.ticket)))),
        );
        expect(ticketed.status).toBe(200);
        expect(ticketed.headers.get("content-type")).toBe("image/png");
        expect(new Uint8Array(yield* Effect.promise(() => ticketed.arrayBuffer()))).toEqual(
          new Uint8Array(png),
        );

        const bare = yield* Effect.promise(() => handler(new Request(blobUrl(null))));
        expect(bare.status).toBe(401);
      }).pipe(Effect.provide(layerEnvironmentAuth)),
    );
  },
);
