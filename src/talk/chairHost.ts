/**
 * Where the supervisor chair a relay is for is hosted — the host-neutral half of relay delivery, decided by the ONE
 * supervisor decision (`../supervisor/authority.ts`'s `decideSupervisor`) over the STRICT supervisor pin record.
 *
 * The record names the chair, so it alone picks the route. A chair the desktop app hosts is reached only by its own
 * courier through the session harness, so a relay for it is held, never typed by the relay itself. A chair cmux hosts
 * is reached by `./supervisorDelivery.ts`, which uses the record's workspace id only to LOCATE the workspace and then
 * looks for the record's own session in it before typing. No record is nobody — whatever cmux flags pinned, there is
 * no route — and a record that will not read is unreadable, never nobody.
 */
import { APP_SESSION_HANDLE_PREFIX } from "../sessionHarness/appProtocol.js";
import { appHeldPin, cmuxHeldPin } from "../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { decideSupervisor } from "../supervisor/authority.js";
import type { VisibleSupervisorSession } from "../supervisor/session.js";

/**
 * Where the chair is hosted. `app` names the desktop app's session and the harness handle that addresses it; `cmux`
 * names the recorded session and the workspace that locates it; `nobody` is no record at all; `unreadable` is a
 * record there and not trusted.
 */
export type ChairHost =
  | { readonly kind: "app"; readonly appSessionId: string; readonly handle: string }
  | {
      readonly kind: "cmux";
      readonly session: VisibleSupervisorSession;
      readonly workspaceId: string;
      readonly workspaceRef: string;
    }
  | { readonly kind: "nobody" }
  | { readonly kind: "unreadable"; readonly why: string };

/**
 * The host the strict pin record names for the chair.
 *
 * @param disposition what the pin file holds, read strictly
 * @returns the app session and its `app:<id>` handle, the recorded cmux session and its workspace, nobody when no
 *   record exists, or why the record is not trusted
 */
export function chairHostOf({ disposition }: { disposition: SupervisorPinDisposition }): ChairHost {
  const authority = decideSupervisor({ candidate: { kind: "not-asked" }, disposition });
  if (authority.kind === "nobody") {
    return { kind: "nobody" };
  }
  if (authority.kind === "unresolved") {
    return { kind: "unreadable", why: authority.why };
  }
  const app = appHeldPin({ pin: authority.record });
  if (app !== undefined) {
    return { appSessionId: app.appSessionId, handle: `${APP_SESSION_HANDLE_PREFIX}${app.appSessionId}`, kind: "app" };
  }
  const cmux = cmuxHeldPin({ pin: authority.record })!;
  return { kind: "cmux", session: cmux.session, workspaceId: cmux.workspaceId, workspaceRef: cmux.workspaceRef };
}
