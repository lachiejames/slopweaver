/**
 * Whether an app session may go on to take the supervisor pin, given what a read of cmux came to and the pin record
 * beside it — the ONE gate both `cmux pin` on an app session (`../cli/commands/cmux/pinApp.ts`) and a Recovery press
 * before it opens an app chair (`../cli/commands/fleet/recoverChair.ts`, judged in `../fleet/recoveryPass.ts`) apply,
 * so the press can never open a chair the pin would then refuse.
 *
 * Only a read that ANSWERED lets an app session go on: with no answer, a pinned cmux workspace cannot be ruled out,
 * and one supervisor is the rule. The outcomes the gate tells apart:
 *
 * - **access-denied** — cmux runs in `cmuxOnly` mode and answers only a process carrying the capability token it
 *   exports into its own surfaces (`docs/cmux-client/socket-and-measured-facts.md`). The desktop app starts its
 *   sessions outside cmux, so none carries one. MEASURED: two Recovery successors on a `cmuxOnly` cmux both abandoned
 *   at `cmux pin` with "Access denied - only processes started inside cmux can connect"; repro, from an app session:
 *   `slopweaver cmux pin`.
 * - **unreadable** — anything else. A closed cmux lands here: its connect failure is `transport-unavailable`
 *   (`../cmux/errors.ts`), the same as a wrong socket path or a reset, so the socket cannot say "not running".
 *
 * The pin record rides beside the outcome, for a later outcome judged with it HERE so both callers move at once. The
 * row `the-supervisor-is-the-session-the-pin-record-names` makes the record the one authority on who the supervisor
 * is; once it lands this gate is expected to go, with both callers reading the record alone.
 */
import type { Result } from "#lib/result.js";
import type { SessionHarnessError } from "../sessionHarness/errors.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { AppPinErrors } from "./appPin.js";

/** Why cmux's pinned workspaces could not be read, as the read's caller carries it. */
export interface AppPinCmuxReadFailure {
  readonly message: string;
  /** cmux answered, and refused this process its socket (`cmuxOnly`). */
  readonly accessDenied?: true;
}

/** What one read of cmux's pinned workspaces came to. */
export type AppPinCmuxRead =
  | { readonly kind: "answered"; readonly pinnedWorkspaceRefs: readonly string[] }
  | { readonly kind: "access-denied"; readonly why: string }
  | { readonly kind: "unreadable"; readonly why: string };

/** A read that did not answer. */
type AppPinCmuxUnanswered = Exclude<AppPinCmuxRead, { readonly kind: "answered" }>;

/** Whether an app session may go on to the pin's own collision rule, and why not when it may not. */
export type AppPinCmuxGate =
  | { readonly kind: "may-pin"; readonly pinnedWorkspaceRefs: readonly string[] }
  | { readonly kind: "cannot-pin"; readonly read: AppPinCmuxUnanswered };

/**
 * The pinned refs out of one cmux inventory read, its failure carrying whether cmux refused the socket.
 *
 * @param listed cmux's workspace rows as the session harness read them, or its typed failure
 * @returns the refs of every pinned workspace, or the failure with `accessDenied` set on a `cmuxOnly` refusal
 */
export function appPinCmuxListedOf({
  listed,
}: {
  listed: Result<readonly { readonly pinned: boolean; readonly workspaceRef: string }[], SessionHarnessError>;
}): Result<readonly string[], AppPinCmuxReadFailure> {
  return listed
    .map((workspaces) => workspaces.filter((workspace) => workspace.pinned).map((workspace) => workspace.workspaceRef))
    .mapErr((error): AppPinCmuxReadFailure => {
      if (error.code === "HARNESS_UNAVAILABLE" && error.accessDenied === true) {
        return { accessDenied: true, message: error.message };
      }
      return { message: error.message };
    });
}

/**
 * Name what one read of cmux's pinned workspaces came to.
 *
 * @param result the pinned workspace refs, or why they could not be read
 * @returns answered with the refs, access-denied for a `cmuxOnly` refusal, else unreadable
 */
export function appPinCmuxReadOf({
  result,
}: {
  result: Result<readonly string[], AppPinCmuxReadFailure>;
}): AppPinCmuxRead {
  if (result.isOk()) {
    return { kind: "answered", pinnedWorkspaceRefs: result.value };
  }
  if (result.error.accessDenied === true) {
    return { kind: "access-denied", why: result.error.message };
  }
  return { kind: "unreadable", why: result.error.message };
}

/**
 * The gate: whether an app session may go on to take the pin.
 *
 * @param read what the read of cmux came to
 * @param disposition the pin record as it reads now, beside the read for the outcome the finding adds; unread today
 * @returns may-pin with the refs the collision rule checks, or cannot-pin with the read that did not answer
 */
export function appPinCmuxGate({
  read,
}: {
  read: AppPinCmuxRead;
  disposition: SupervisorPinDisposition;
}): AppPinCmuxGate {
  if (read.kind === "answered") {
    return { kind: "may-pin", pinnedWorkspaceRefs: read.pinnedWorkspaceRefs };
  }
  return { kind: "cannot-pin", read };
}

/** The gate's verdict beside the pin record it was judged with, as a Recovery press reads both. */
export interface AppChairPinLook {
  readonly disposition: SupervisorPinDisposition;
  readonly gate: AppPinCmuxGate;
}

/** What a Recovery press says of an app chair it will not open while cmux refuses app sessions. */
export const APP_CHAIR_CMUX_REFUSED_REASON =
  "cmux refuses app sessions while it runs (cmuxOnly), so an app chair could never take the pin";

/**
 * Why no app chair could take the pin past this gate, in words the Fleet page shows; `undefined` when one could.
 *
 * With no pin record a Recovery chair takes the pin with a bare `cmux pin`, whose collision rule (`appPinPlan`,
 * `./appPin.ts`) refuses beside any workspace cmux has pinned, so the press refuses there too, in that rule's own
 * words. A record that is present sends the chair to `cmux takeover`, which this gate does not judge.
 *
 * @param gate the gate's verdict
 * @param disposition the pin record, which decides whether the chair would take the pin bare
 * @returns the refusal, or `undefined` past a gate that lets the pin go on
 */
export function appChairPinBlock({ disposition, gate }: AppChairPinLook): string | undefined {
  if (gate.kind === "may-pin") {
    if (disposition.kind === "absent" && gate.pinnedWorkspaceRefs.length > 0) {
      return AppPinErrors.cmuxHeld({ workspaceRefs: gate.pinnedWorkspaceRefs }).message;
    }
    return undefined;
  }
  switch (gate.read.kind) {
    case "access-denied":
      return APP_CHAIR_CMUX_REFUSED_REASON;
    case "unreadable":
      return `cmux could not be read (${gate.read.why}), so an app chair could never take the pin`;
    default: {
      const unreachable: never = gate.read;
      return unreachable;
    }
  }
}
