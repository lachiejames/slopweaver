/**
 * What a direct `slopweaver cmux pin` may write — the pure decision both arms share, a cmux workspace's and an app
 * session's (`../cli/commands/cmux/pinWorkspace.ts`, `../cli/commands/cmux/pinApp.ts`).
 *
 * The supervisor is the session the pin record names (`./authority.ts`), so this module asks `decideSupervisor` with
 * the caller's own vendor session and its own location, and nothing else. cmux's `pinned` flag is never an input: a
 * flag cmux restored on relaunch, or one a hand `cmux pin` set, names nobody and blocks nobody.
 *
 * - No record: record the caller.
 * - A record naming the caller's session: where nothing moved it is left as written (a cmux caller only restores its
 *   own flag); where the caller moved, it is rewritten at the caller's location.
 * - A record naming another session AT the caller's own location (the same cmux workspace id, or the same vouched app
 *   session id): a RE-RECORD (`./reRecord.ts`) — the chair whose id changed in place. The caller checks the recorded
 *   session is gone before it writes.
 * - A record naming another session anywhere else: refused; the seat moves between two holders only by
 *   `slopweaver cmux takeover`.
 * - A record that will not read: refused, because it could name anyone.
 */
import { err, ok, type Result } from "#lib/result.js";
import { appHeldPin, cmuxHeldPin, supervisorPinLabel } from "../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { decideSupervisor } from "./authority.js";
import { type SupervisorSession, supervisorSessionLabel, type VisibleSupervisorSession } from "./session.js";

/** Where the caller runs: its own cmux workspace, or its own app session the app vouched for. */
export type PinLocation =
  { readonly kind: "cmux"; readonly workspaceId: string } | { readonly kind: "app"; readonly appSessionId: string };

/** What a direct pin comes to, when it is allowed. */
export type PinPlan =
  | { readonly kind: "record" }
  | { readonly kind: "already-recorded" }
  | { readonly kind: "relocate" }
  | { readonly kind: "re-record"; readonly from: VisibleSupervisorSession };

/** The record names a different session somewhere else, so writing this one would replace it by precedence. */
export interface PinOtherRecordedError {
  readonly code: "OTHER_PIN_RECORDED";
  readonly message: string;
}

/** The record is there and will not read, so whose it is cannot be said. */
export interface PinRecordUnreadableError {
  readonly code: "PIN_RECORD_UNREADABLE";
  readonly message: string;
}

/** Why a caller may not record itself as the supervisor. */
export type PinPlanError = PinOtherRecordedError | PinRecordUnreadableError;

/** Each {@link PinPlanError}, built with its message. */
export const PinPlanErrors = {
  otherRecorded: ({ label, session }: { label: string; session: SupervisorSession }): PinOtherRecordedError => ({
    code: "OTHER_PIN_RECORDED",
    message:
      `the supervisor pin record names session ${supervisorSessionLabel({ session })} at ${label}, so recording ` +
      "this session would replace it by precedence — take over with `slopweaver cmux takeover` instead",
  }),
  unreadable: ({ why }: { why: string }): PinRecordUnreadableError => ({
    code: "PIN_RECORD_UNREADABLE",
    message: `${why}, and it could name any session, so it is not overwritten`,
  }),
} as const;

/**
 * Whether the record's location is the caller's own: the same cmux workspace id, or the same app session id.
 *
 * @param disposition a readable record
 * @param location where the caller runs
 * @returns true when the record locates its session exactly where the caller is
 */
function recordedAtCaller({
  disposition,
  location,
}: {
  disposition: Extract<SupervisorPinDisposition, { kind: "pin" }>;
  location: PinLocation;
}): boolean {
  if (location.kind === "cmux") {
    return cmuxHeldPin({ pin: disposition.record })?.workspaceId === location.workspaceId;
  }
  return appHeldPin({ pin: disposition.record })?.appSessionId === location.appSessionId;
}

/**
 * Decide what a direct pin of the caller's own session, at its own location, may write.
 *
 * @param disposition the pin record, read strictly so an unreadable one is not taken for absence
 * @param session the caller's own vendor session
 * @param location the caller's own workspace or vouched app session
 * @returns the plan to perform, or why it is refused
 */
export function supervisorPinPlan({
  disposition,
  session,
  location,
}: {
  disposition: SupervisorPinDisposition;
  session: VisibleSupervisorSession;
  location: PinLocation;
}): Result<PinPlan, PinPlanError> {
  if (disposition.kind === "unreadable") {
    return err(PinPlanErrors.unreadable({ why: disposition.why }));
  }
  const authority = decideSupervisor({ candidate: { kind: "session", session }, disposition });
  if (authority.kind !== "held" || disposition.kind !== "pin") {
    return ok({ kind: "record" });
  }
  const here = recordedAtCaller({ disposition, location });
  if (authority.relation === "same-session") {
    return ok(here ? { kind: "already-recorded" } : { kind: "relocate" });
  }
  if (here) {
    return ok({ from: authority.record.session, kind: "re-record" });
  }
  return err(
    PinPlanErrors.otherRecorded({
      label: supervisorPinLabel({ pin: authority.record }),
      session: authority.record.session,
    }),
  );
}
