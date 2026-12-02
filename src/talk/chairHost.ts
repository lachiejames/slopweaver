/**
 * Where the supervisor chair a relay is for is hosted, read off the STRICT supervisor pin — the host-neutral half of
 * relay delivery. A chair the desktop app hosts is reached only by its own courier through the session harness, so a
 * relay for it is held, never typed by the relay itself; a chair cmux hosts keeps its own adapter,
 * `./supervisorDelivery.ts`'s `supervisorTargetOf`, which reads cmux's live pinned flag rather than the file.
 */
import { APP_SESSION_HANDLE_PREFIX } from "../sessionHarness/appProtocol.js";
import { appHeldPin } from "../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";

/**
 * Where the chair is hosted. `app` names the desktop app's session and the harness handle that addresses it; `cmux`
 * is a pin on a cmux workspace, or no pin at all, where cmux's live pinned flag decides as it always has; `unreadable`
 * is a pin file there and not trusted.
 */
export type ChairHost =
  | { readonly kind: "app"; readonly appSessionId: string; readonly handle: string }
  | { readonly kind: "cmux" }
  | { readonly kind: "unreadable"; readonly why: string };

/**
 * The host the strict pin names for the chair.
 *
 * @param disposition what the pin file holds, read strictly
 * @returns the app session and its `app:<id>` handle, cmux, or why the pin is not trusted
 */
export function chairHostOf({ disposition }: { disposition: SupervisorPinDisposition }): ChairHost {
  if (disposition.kind === "unreadable") {
    return { kind: "unreadable", why: disposition.why };
  }
  if (disposition.kind === "absent") {
    return { kind: "cmux" };
  }
  const app = appHeldPin({ pin: disposition.record });
  if (app === undefined) {
    return { kind: "cmux" };
  }
  return { appSessionId: app.appSessionId, handle: `${APP_SESSION_HANDLE_PREFIX}${app.appSessionId}`, kind: "app" };
}
