import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import {
  ElementRecord,
  EvidenceBundle,
  GitObjectSha,
  VisualBlobRef,
  VisualDiffError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";

const gunzip = NodeUtil.promisify(NodeZlib.gunzip);

const MAX_BUNDLE_BYTES = 16 * 1024 * 1024;
const MAX_BLOB_BYTES = 64 * 1024 * 1024;
const MAX_ELEMENT_INDEX_BYTES = 32 * 1024 * 1024;
const STORE_DIR_CACHE_LIMIT = 64;

export interface StoredBundle {
  readonly bundle: EvidenceBundle;
  /** Changes when the bundle file is rewritten, so cached diffs notice a recapture. */
  readonly stamp: string;
}

/** Reads the capture CLI's store for one repository. Every method is bound to a verified workspace. */
export interface EvidenceHandle {
  readonly readBundle: (
    sha: GitObjectSha,
  ) => Effect.Effect<Option.Option<StoredBundle>, VisualDiffError>;
  readonly readBlob: (ref: VisualBlobRef) => Effect.Effect<Uint8Array, VisualDiffError>;
  readonly readElements: (
    ref: VisualBlobRef,
  ) => Effect.Effect<ReadonlyArray<ElementRecord>, VisualDiffError>;
}

export class EvidenceStore extends Context.Service<
  EvidenceStore,
  { readonly open: (cwd: string) => Effect.Effect<EvidenceHandle, VisualDiffError> }
>()("t3/visualEvidence/EvidenceStore") {}

const decodeBundle = Schema.decodeUnknownEffect(Schema.fromJsonString(EvidenceBundle));
const decodeElements = Schema.decodeUnknownEffect(
  Schema.Array(Schema.fromJsonString(ElementRecord)),
);

const refHex = (ref: VisualBlobRef) => ref.slice("sha256:".length);

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const workspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const storeDirs = new Map<string, string>();

  const resolveStoreDir = Effect.fn("EvidenceStore.resolveStoreDir")(function* (cwd: string) {
    const cached = storeDirs.get(cwd);
    if (cached !== undefined) return cached;
    const result = yield* git
      .execute({
        operation: "EvidenceStore.resolveStoreDir",
        cwd,
        args: ["rev-parse", "--git-common-dir"],
        timeoutMs: 10_000,
      })
      .pipe(Effect.mapError((cause) => new VisualDiffError({ reason: "git-failed", cwd, cause })));
    const dir = path.join(path.resolve(cwd, result.stdout.trim()), "t3-visual");
    if (storeDirs.size >= STORE_DIR_CACHE_LIMIT) storeDirs.clear();
    storeDirs.set(cwd, dir);
    return dir;
  });

  const readCapped = Effect.fn("EvidenceStore.readCapped")(function* (
    cwd: string,
    file: string,
    limit: number,
  ) {
    const info = yield* fileSystem.stat(file).pipe(
      Effect.asSome,
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.succeedNone
            : Effect.fail(new VisualDiffError({ reason: "evidence-invalid", cwd, cause })),
      }),
    );
    if (Option.isNone(info)) return Option.none();
    if (Number(info.value.size) > limit) {
      return yield* new VisualDiffError({ reason: "evidence-too-large", cwd });
    }
    const bytes = yield* fileSystem
      .readFile(file)
      .pipe(
        Effect.mapError((cause) => new VisualDiffError({ reason: "evidence-invalid", cwd, cause })),
      );
    return Option.some({ bytes, info: info.value });
  });

  const open = Effect.fn("EvidenceStore.open")(function* (cwd: string) {
    yield* workspaces
      .assertContains(cwd)
      .pipe(
        Effect.mapError(
          (cause) => new VisualDiffError({ reason: "workspace-unknown", cwd, cause }),
        ),
      );
    const dir = yield* resolveStoreDir(cwd);

    const readBundle = Effect.fn("EvidenceStore.readBundle")(function* (sha: GitObjectSha) {
      const read = yield* readCapped(
        cwd,
        path.join(dir, "bundles", `${sha}.json`),
        MAX_BUNDLE_BYTES,
      );
      if (Option.isNone(read)) return Option.none<StoredBundle>();
      const bundle = yield* decodeBundle(new TextDecoder().decode(read.value.bytes)).pipe(
        Effect.mapError((cause) => new VisualDiffError({ reason: "evidence-invalid", cwd, cause })),
      );
      if (bundle.sha !== sha) {
        return yield* new VisualDiffError({ reason: "evidence-invalid", cwd });
      }
      const modified = Option.map(read.value.info.mtime, (date) => date.getTime());
      return Option.some<StoredBundle>({
        bundle,
        stamp: `${Option.getOrElse(modified, () => 0)}:${read.value.info.size}`,
      });
    });

    const readBlob = Effect.fn("EvidenceStore.readBlob")(function* (ref: VisualBlobRef) {
      const hex = refHex(ref);
      const read = yield* readCapped(
        cwd,
        path.join(dir, "blobs", hex.slice(0, 2), hex),
        MAX_BLOB_BYTES,
      );
      if (Option.isNone(read)) return yield* new VisualDiffError({ reason: "blob-not-found", cwd });
      return read.value.bytes;
    });

    const readElements = Effect.fn("EvidenceStore.readElements")(function* (ref: VisualBlobRef) {
      const compressed = yield* readBlob(ref);
      const text = yield* Effect.tryPromise({
        try: () => gunzip(compressed, { maxOutputLength: MAX_ELEMENT_INDEX_BYTES }),
        catch: (cause) => new VisualDiffError({ reason: "evidence-invalid", cwd, cause }),
      });
      const lines = text
        .toString("utf8")
        .split("\n")
        .filter((line) => line.trim() !== "");
      return yield* decodeElements(lines).pipe(
        Effect.mapError((cause) => new VisualDiffError({ reason: "evidence-invalid", cwd, cause })),
      );
    });

    return { readBundle, readBlob, readElements } satisfies EvidenceHandle;
  });

  return EvidenceStore.of({ open });
});

export const layer = Layer.effect(EvidenceStore, make);
