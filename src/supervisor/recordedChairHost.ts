/**
 * Which session the supervisor pin record names as the chair, and on which host — the one answer every reader that
 * would otherwise judge a cmux workspace's Claude tab asks first, so a Codex chair is never judged through a Claude
 * session beside it, and a pinned, titled workspace with no record behind it is never judged as the chair at all.
 *
 * The record alone decides, through `./authority.ts`'s `decideSupervisor`: no record is nobody, a record names its
 * session, and a record that is there and will not read is unresolved, never nobody, because it could name anyone.
 * The supervisor chain journal is history and is never consulted here, so a damaged or newer chain line bears on
 * nothing this module answers.
 *
 * The read is STRICT (`readSupervisorPinDisposition`): read as absence, a mixed-shape pin would let a Claude-only
 * reader judge a Claude tab beside the Codex chair it names.
 */
import { supervisorPinTarget } from "../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { readSupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { decideSupervisor } from "./authority.js";
import type { VisibleSessionHost, VisibleSupervisorSession } from "./session.js";

/** The cmux workspace a cmux-hosted record locates its session in — location only, never identity. */
interface RecordedChairWorkspace {
  readonly workspaceId: string;
  readonly workspaceRef: string;
}

/** What the record says about the chair: nobody, one session, or a record that could not be trusted. */
export type RecordedChair =
  | { readonly kind: "absent" }
  | {
      readonly kind: "session";
      readonly session: VisibleSupervisorSession;
      readonly pinnedAtIso: string;
      /** Where a cmux-hosted record locates its session; absent for a session the desktop app hosts. */
      readonly workspace?: RecordedChairWorkspace;
    }
  | { readonly kind: "unresolved"; readonly why: string };

/** The recorded chair's host, `unresolved` when the record could not be trusted to name one. */
export type RecordedChairHost = VisibleSessionHost | "unresolved";

/** Why a Claude-only reader stops when the record could not be trusted to name the chair's host. */
export const UNRESOLVED_CHAIR_RECORD =
  "the supervisor pin record would not read cleanly, so who holds the chair is unknown and no Claude session is judged as the chair";

/**
 * The repair for a record that will not read, shared by every reader that holds on one — the chair gate and a Recovery
 * press — so both name the same way back.
 */
export const UNREADABLE_RECORD_REPAIR =
  "the session that believes it is the chair, from its own tab, repairs or removes the record (`$SLOPWEAVER_HOME/sessions/supervisor-pin.json`)";

/** Why a reader stops when no record names the chair at all: nobody holds it, whatever a cmux pin or title shows. */
export const UNMEASURED_CHAIR_HOST =
  "no supervisor pin record names a supervisor, so nobody holds the chair and no session in a pinned cmux workspace is judged as the chair";

/**
 * The recorded chair and the instant its record took the chair, decided by the pin record alone.
 *
 * @param pin the strict pin read
 * @returns the chair with its cmux location when it has one, nobody recorded, or why the record is not trusted
 */
export function recordedChairOf({ pin }: { pin: SupervisorPinDisposition }): RecordedChair {
  const authority = decideSupervisor({ candidate: { kind: "not-asked" }, disposition: pin });
  if (authority.kind === "nobody") {
    return { kind: "absent" };
  }
  if (authority.kind === "unresolved") {
    return { kind: "unresolved", why: authority.why };
  }
  const { record } = authority;
  if (Number.isNaN(Date.parse(record.pinnedAtIso))) {
    return { kind: "unresolved", why: "the supervisor pin carries an instant that does not parse" };
  }
  const target = supervisorPinTarget({ pin: record });
  if (target.kind === "cmux") {
    return {
      kind: "session",
      pinnedAtIso: record.pinnedAtIso,
      session: record.session,
      workspace: { workspaceId: target.workspaceId, workspaceRef: target.workspaceRef },
    };
  }
  return { kind: "session", pinnedAtIso: record.pinnedAtIso, session: record.session };
}

/**
 * {@link recordedChairOf} over the pin record in a home.
 *
 * @param home the Slopweaver home the pin record lives under
 * @returns the chair, nobody recorded, or why the record is not trusted
 */
export function readRecordedChair({ home }: { home: string }): RecordedChair {
  return recordedChairOf({ pin: readSupervisorPinDisposition({ home }) });
}

/**
 * The recorded chair's host, as {@link readRecordedChair} names the chair.
 *
 * @param home the Slopweaver home the pin record lives under
 * @returns the host, `unresolved` when the record is not trusted, or `undefined` when nothing is recorded
 */
export function readRecordedChairHost({ home }: { home: string }): RecordedChairHost | undefined {
  const chair = readRecordedChair({ home });
  if (chair.kind === "absent") {
    return undefined;
  }
  if (chair.kind === "unresolved") {
    return "unresolved";
  }
  return chair.session.host;
}
