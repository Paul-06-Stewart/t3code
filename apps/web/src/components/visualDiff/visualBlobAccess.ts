import { useAtomValue } from "@effect/atom-react";
import { mintMediaTicket } from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentSession } from "~/state/session";

const RENEW_MARGIN_MS = 30_000;
const RETRY_INTERVAL_MS = 10_000;

export interface VisualBlobAccess {
  readonly httpBaseUrl: string;
  readonly wsTicket: string | null;
  readonly expiresAtMillis: number | null;
}

/** Cookie connections need no ticket; bearer and DPoP connections mint a media ticket, as device and preview streams do. */
const accessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      if (prepared.httpAuthorization === null) {
        return Effect.succeed<VisualBlobAccess>({
          httpBaseUrl: prepared.httpBaseUrl,
          wsTicket: null,
          expiresAtMillis: null,
        });
      }
      return mintMediaTicket(prepared).pipe(
        Effect.map((ticket): VisualBlobAccess => ({
          httpBaseUrl: prepared.httpBaseUrl,
          wsTicket: Redacted.value(ticket.ticket),
          expiresAtMillis: DateTime.toEpochMillis(ticket.expiresAt),
        })),
      );
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`visual-blob-access:${environmentId}`)),
);

/** Renews the ticket before it expires, so images that load lazily later still authenticate. */
const renewingAccessAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const access = accessAtom(environmentId);
    const result = get(access);
    const delay = AsyncResult.isFailure(result)
      ? RETRY_INTERVAL_MS
      : AsyncResult.isSuccess(result) && result.value.expiresAtMillis !== null
        ? Math.max(0, result.value.expiresAtMillis - Date.now() - RENEW_MARGIN_MS)
        : null;
    if (delay !== null) {
      const timer = setTimeout(() => get.refresh(access), delay);
      get.addFinalizer(() => clearTimeout(timer));
    }
    return result;
  }),
);

export function useVisualBlobAccess(environmentId: EnvironmentId): VisualBlobAccess | null {
  const result = useAtomValue(renewingAccessAtom(environmentId));
  return AsyncResult.isSuccess(result) ? result.value : null;
}
