/**
 * The second lifetime tripwire, pure: a message travels only along the supervisor-to-session arrows. The supervisor
 * messages a session; a session never messages another session, and never types into the supervisor's box — it
 * reports with SendMessage and the supervisor relays. Decided here once, and applied to every message the guarded
 * harness sends (`./openPullRequestGuard.ts`'s `guardedSessionHarness`), whichever verb asked.
 *
 * | Caller                                   | Target            | Verdict                                  |
 * | ---------------------------------------- | ----------------- | ---------------------------------------- |
 * | the supervisor                           | a session         | sent                                     |
 * | a session                                | itself            | sent: a session reaching its own box     |
 * | anyone else                              | the supervisor    | held: that box is the owner's            |
 * | a session                                | another session   | held: report to the supervisor instead   |
 * | no session at all (the owner's terminal) | a session         | sent: no session sent it                 |
 * | a session claim that did not verify      | a session         | held: who sent it cannot be said         |
 * | anyone, with the pin unreadable          | anyone            | held: neither role can be said           |
 *
 * The supervisor is the session the STRICT pin record names by host and id (`../supervisor/authority.ts`); a caller at
 * the record's location running any other session is not it. A cmux pin flag never ADMITS or SEATS; it may only hold:
 * a flag on the TARGET keeps typed text out of a box that reads as the owner's, so a seat cannot type into a flagged
 * workspace the record lost, and no caller is ever let through, or made the supervisor, by a flag.
 *
 * Residue, stated: a subagent inherits its parent's identity, so a subagent of the supervisor reads as the
 * supervisor here. The hook half (`../admit/cmuxSendSupervisorGuard.ts`) holds a subagent's reach into the
 * supervisor by its `agent_id`, which only the hook payload carries. A HOLD, never a hatch: the correction is always
 * available — report to the supervisor and let it relay.
 */
import { isPinnedSupervisorWorkspace } from "../cmux/supervisorWorkspace.js";
import type { SupervisorPinRecord } from "../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { isSupervisorSession } from "../supervisor/authority.js";
import type { VisibleSupervisorSession } from "../supervisor/session.js";
import { APP_SESSION_HANDLE_PREFIX } from "./appProtocol.js";

/** Which host a session sits in — the half of its identity a pin is matched by. */
export type ArrowHost = "cmux" | "app";

/** Who is sending, as far as this process can establish. */
export type MessageCaller =
  /**
   * A session this process runs inside, by its host's own id: the cmux workspace, or the app session. `vendor` is the
   * Claude Code or Codex session running there, when this process can name it — the identity a pin is matched by.
   */
  | {
      readonly kind: "session";
      readonly host: ArrowHost;
      readonly id: string;
      readonly vendor?: VisibleSupervisorSession | undefined;
    }
  /** No session at all: no cmux workspace, no app session — the owner's own terminal. */
  | { readonly kind: "none" }
  /** A session claim that did not verify, so who is sending cannot be said. */
  | { readonly kind: "unproven"; readonly why: string };

/** The session a message is aimed at, as the harness resolved it. */
export interface MessageTarget {
  /** The harness's id for it: the cmux workspace id, or the app session id. */
  readonly id: string;
  readonly handle: string;
  /** cmux's own live pin flag and title, which name the supervisor's workspace even without a record. */
  readonly pinned: boolean;
  readonly title: string | undefined;
}

/** What the arrow decided. */
export type MessageArrowVerdict = { readonly kind: "sent" } | { readonly kind: "held"; readonly detail: string };

/** The arrows the fleet sends along, named in every hold. */
const ALLOWED =
  "only the supervisor messages a session; a session reports to the supervisor with SendMessage, and the supervisor relays";

/**
 * Which host a resolved target sits in: an app session's handle carries the app's prefix.
 *
 * @param handle the target's handle
 * @returns the host
 */
export function targetHost({ handle }: { handle: string }): ArrowHost {
  return handle.startsWith(APP_SESSION_HANDLE_PREFIX) ? "app" : "cmux";
}

/** Whether a pin names one session by its host and id. */
function pinNames({ pin, host, id }: { pin: SupervisorPinRecord; host: ArrowHost; id: string }): boolean {
  if ("appSessionId" in pin) {
    return host === "app" && pin.appSessionId === id;
  }
  return host === "cmux" && pin.workspaceId === id;
}

/** How a caller reads in a hold. */
function callerLabel({ caller }: { caller: MessageCaller }): string {
  switch (caller.kind) {
    case "session":
      return caller.host === "app" ? `${APP_SESSION_HANDLE_PREFIX}${caller.id}` : `cmux workspace ${caller.id}`;
    case "none":
      return "a process in no session";
    case "unproven":
      return "an unverified session";
    default: {
      const exhaustive: never = caller;
      return exhaustive;
    }
  }
}

/** One hold's line: what was held, the arrow it was, and the arrows that are allowed. */
function held({
  caller,
  target,
  why,
}: {
  caller: MessageCaller;
  target: MessageTarget;
  why: string;
}): MessageArrowVerdict {
  return {
    detail: `held a message from ${callerLabel({ caller })} to ${target.handle}: ${why} — ${ALLOWED}`,
    kind: "held",
  };
}

/**
 * Decide one message's arrow, by the table in the file header, each step stopping at the first answer.
 *
 * @param caller who is sending, as established by the caller's own process
 * @param target the session the message is aimed at
 * @param pin the supervisor pin, read strictly
 * @returns sent, or held with its one line
 */
export function messageArrowVerdict({
  caller,
  target,
  pin,
}: {
  caller: MessageCaller;
  target: MessageTarget;
  pin: SupervisorPinDisposition;
}): MessageArrowVerdict {
  if (pin.kind === "unreadable") {
    return held({ caller, target, why: `${pin.why}, so neither end's role can be said` });
  }
  const host = targetHost({ handle: target.handle });
  if (caller.kind === "session" && caller.host === host && caller.id === target.id) {
    return { kind: "sent" };
  }
  const record = pin.kind === "pin" ? pin.record : undefined;
  const targetIsSupervisor =
    isPinnedSupervisorWorkspace({ pinned: target.pinned, title: target.title }) ||
    (record !== undefined && pinNames({ host, id: target.id, pin: record }));
  if (targetIsSupervisor) {
    return held({
      caller,
      target,
      why: "it is the pinned supervisor, the box the owner types into, and text typed there reads as the owner's own",
    });
  }
  switch (caller.kind) {
    case "none":
      return { kind: "sent" };
    case "unproven":
      return held({ caller, target, why: `the sending session did not verify (${caller.why})` });
    case "session":
      return sessionCallerVerdict({ caller, pin, record, target });
    default: {
      const exhaustive: never = caller;
      return exhaustive;
    }
  }
}

/**
 * A session caller's arrow to a target that is not the supervisor: sent only when the caller IS the recorded
 * supervisor session.
 *
 * @param caller the sending session, as its own process established it
 * @param target the session the message is aimed at
 * @param pin the supervisor pin, read strictly and readable
 * @param record the pin record, when there is one
 * @returns sent, or held with its one line
 */
function sessionCallerVerdict({
  caller,
  target,
  pin,
  record,
}: {
  caller: Extract<MessageCaller, { kind: "session" }>;
  target: MessageTarget;
  pin: SupervisorPinDisposition;
  record: SupervisorPinRecord | undefined;
}): MessageArrowVerdict {
  // The record's location only finds the chair; its host and session id identify it, so a fresh session in the
  // recorded workspace, or one this process cannot name, is a session like any other.
  const atRecordedLocation = record !== undefined && pinNames({ host: caller.host, id: caller.id, pin: record });
  if (
    atRecordedLocation &&
    caller.vendor !== undefined &&
    isSupervisorSession({ disposition: pin, session: caller.vendor })
  ) {
    return { kind: "sent" };
  }
  if (atRecordedLocation) {
    return held({
      caller,
      target,
      why: "it runs where the pin record locates the supervisor but is not the session the record names — the supervisor re-records with `slopweaver cmux pin` from there",
    });
  }
  return held({ caller, target, why: "a session never messages another session" });
}
