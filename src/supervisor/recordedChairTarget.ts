/**
 * The pure half of the chair read: off the strict supervisor pin record alone, which session is the chair, where it is
 * to be read, and whether a given Claude session is the one the record names. The record decides
 * (`./authority.ts`'s `decideSupervisor`); a workspace only locates. The effectful walk is `./chairRead.ts`.
 */
import {
  type AppSupervisorPinRecord,
  appHeldPin,
  type ClaudeCmuxSupervisorPin,
  claudeCmuxHeldPin,
  supervisorPinLabel,
} from "../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { decideSupervisor, isSupervisorSession } from "./authority.js";
import type { CallerPinBinding, ChairUnresolvedCause } from "./chairGate.js";
import { UNMEASURED_CHAIR_HOST, UNRESOLVED_CHAIR_RECORD } from "./recordedChairHost.js";
import { supervisorSessionLabel } from "./session.js";

/** Why a Codex-held chair reads no Claude chair: no Claude tab in the recorded workspace is the chair then. */
export const CODEX_PIN_HAS_NO_CLAUDE_CHAIR =
  "the recorded chair is a Codex thread, so no Claude session in its workspace is the chair";

/**
 * Whether the supervisor-pin record names this session, decided by {@link decideSupervisor}.
 *
 * @param disposition the record, read strictly
 * @param sessionId the caller's own session id
 * @returns holder on an exact host-and-id match, else the session the record names, unrecorded for no record, and
 *   unresolved for a record that is there and will not read — which could name this session or any other
 */
export function callerPinBinding({
  disposition,
  sessionId,
}: {
  disposition: SupervisorPinDisposition;
  sessionId: string;
}): CallerPinBinding {
  const authority = decideSupervisor({
    candidate: { kind: "session", session: { host: "claude-code", id: sessionId } },
    disposition,
  });
  if (authority.kind === "nobody") {
    return { kind: "unrecorded" };
  }
  if (authority.kind === "unresolved") {
    return { kind: "unresolved", why: authority.why };
  }
  if (authority.relation === "same-session") {
    return { kind: "holder" };
  }
  return {
    holderSessionId: supervisorSessionLabel({ session: authority.record.session }),
    kind: "other",
    seatLabel: supervisorPinLabel({ pin: authority.record }),
  };
}

/** Where the record says the Claude chair is to be read, or why there is no Claude chair to read. */
export type RecordedChairTarget =
  | { readonly kind: "cmux"; readonly pin: ClaudeCmuxSupervisorPin }
  | { readonly kind: "app"; readonly pin: AppSupervisorPinRecord }
  | { readonly kind: "unresolved"; readonly cause: ChairUnresolvedCause; readonly why: string };

/**
 * Decide off the strict pin record alone which session is the chair and where to read it.
 *
 * No record is nobody (`no-chair`), whatever cmux shows pinned or titled; an unreadable record is unresolved, never
 * nobody; a Codex thread in a cmux workspace has no Claude chair to read. An app-held record is handed on whole, so
 * its own reader names a Codex holder with its label.
 *
 * @param disposition the strict pin read
 * @returns the cmux or app record to read, or the unresolved cause and why
 */
export function recordedChairTarget({ disposition }: { disposition: SupervisorPinDisposition }): RecordedChairTarget {
  const authority = decideSupervisor({ candidate: { kind: "not-asked" }, disposition });
  if (authority.kind === "nobody") {
    return { cause: "no-chair", kind: "unresolved", why: UNMEASURED_CHAIR_HOST };
  }
  if (authority.kind === "unresolved") {
    return { cause: "chair-record-unread", kind: "unresolved", why: `${UNRESOLVED_CHAIR_RECORD}: ${authority.why}` };
  }
  const app = appHeldPin({ pin: authority.record });
  if (app !== undefined) {
    return { kind: "app", pin: app };
  }
  const cmux = claudeCmuxHeldPin({ pin: authority.record });
  if (cmux === undefined) {
    return { cause: "codex-chair", kind: "unresolved", why: CODEX_PIN_HAS_NO_CLAUDE_CHAIR };
  }
  return { kind: "cmux", pin: cmux };
}

/**
 * The live sessions the record names — by host and id, never by the workspace they were found in.
 *
 * @param pin the cmux record that located the workspace
 * @param sessions every Claude session found live in that workspace
 * @returns only the session(s) whose id the record names; empty when the recorded session is not live there
 */
export function recordedChairSessions<T extends { readonly sessionId: string }>({
  pin,
  sessions,
}: {
  pin: ClaudeCmuxSupervisorPin;
  sessions: readonly T[];
}): readonly T[] {
  return sessions.filter((reading) =>
    isSupervisorSession({
      disposition: { kind: "pin", record: pin },
      session: { host: "claude-code", id: reading.sessionId },
    }),
  );
}

/**
 * Why a located workspace holds no chair: the recorded session is not live in it, whatever else is.
 *
 * @param pin the cmux record that located the workspace
 * @param liveSessionIds every Claude session id found live there
 * @returns the line naming the recorded session, its workspace, and what is live there instead
 */
export function recordedChairNotLive({
  pin,
  liveSessionIds,
}: {
  pin: ClaudeCmuxSupervisorPin;
  liveSessionIds: readonly string[];
}): string {
  const live =
    liveSessionIds.length === 0 ? "no Claude session is live there" : `live there: ${liveSessionIds.join(", ")}`;
  return (
    `the supervisor pin record names Claude Code session ${pin.session.id} in ${pin.workspaceRef}, and that session ` +
    `is not live there (${live}), so no session in that workspace is judged as the chair`
  );
}
