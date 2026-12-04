/**
 * Who the supervisor is — the ONE decision every reader asks, on cmux or in the desktop app.
 *
 * The supervisor is the visible vendor session the supervisor pin record names (`../sessions/supervisorPinStore.ts`),
 * matched on host AND session id (`./session.ts`'s `sameSupervisorSession`). Nothing else establishes it:
 *
 * - cmux's per-workspace `pinned` flag and the `/slopweaver:supervisor` title are DISPLAY. cmux persists the flag in its
 *   own saved session and restores it on relaunch with no chair behind it, and a hand `cmux pin` can set it with no
 *   record, so a flag is never an input here.
 * - A workspace id, workspace ref or app session id LOCATES the session the record names; it never identifies it. A
 *   workspace id can outlive the chair that ran in it.
 * - The supervisor chain journal is history, never a fallback holder.
 *
 * So no record is nobody, whatever cmux shows, and a record that is there and will not read is unresolved — never
 * nobody, because it could name anyone.
 */
import { err, ok, type Result } from "#lib/result.js";
import { pinnedCmuxWorkspaceId, type SupervisorPinRecord } from "../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { type SupervisorSession, sameSupervisorSession, type VisibleSupervisorSession } from "./session.js";

/** The session a reader is asking about, or none when it only wants to know who holds the pin. */
export type SupervisorCandidate =
  { readonly kind: "not-asked" } | { readonly kind: "session"; readonly session: SupervisorSession };

/** How the asked-about session stands to the recorded holder. */
type SupervisorRelation = "not-asked" | "same-session" | "other-session";

/** Who the supervisor is: the recorded session, nobody, or a record that cannot be trusted to say. */
export type SupervisorAuthority =
  | { readonly kind: "held"; readonly record: SupervisorPinRecord; readonly relation: SupervisorRelation }
  | { readonly kind: "nobody"; readonly reason: "no-record" }
  | { readonly kind: "unresolved"; readonly why: string; readonly named: readonly VisibleSupervisorSession[] };

/**
 * Decide who the supervisor is from the strict pin record, and how a candidate session stands to it.
 *
 * @param disposition the pin record, read strictly so an unreadable one is never taken for absence
 * @param candidate the session asked about; a blank id never matches, so a payload missing it is inert
 * @returns the recorded holder with the candidate's relation, nobody when no record exists, or unresolved
 */
export function decideSupervisor({
  disposition,
  candidate,
}: {
  disposition: SupervisorPinDisposition;
  candidate: SupervisorCandidate;
}): SupervisorAuthority {
  if (disposition.kind === "absent") {
    return { kind: "nobody", reason: "no-record" };
  }
  if (disposition.kind === "unreadable") {
    return { kind: "unresolved", named: disposition.named, why: disposition.why };
  }
  const { record } = disposition;
  if (candidate.kind === "not-asked") {
    return { kind: "held", record, relation: "not-asked" };
  }
  const same =
    candidate.session.id.trim().length > 0 && sameSupervisorSession({ left: record.session, right: candidate.session });
  return { kind: "held", record, relation: same ? "same-session" : "other-session" };
}

/**
 * Whether a session is the supervisor: the record names it, exactly.
 *
 * @param disposition the pin record, read strictly
 * @param session the session asked about
 * @returns true only when a readable record names this host and id
 */
export function isSupervisorSession({
  disposition,
  session,
}: {
  disposition: SupervisorPinDisposition;
  session: SupervisorSession;
}): boolean {
  const authority = decideSupervisor({ candidate: { kind: "session", session }, disposition });
  return authority.kind === "held" && authority.relation === "same-session";
}

/**
 * The cmux workspace that LOCATES the recorded supervisor, for a verb that must leave the chair's tab alone. It
 * locates and never identifies: whoever runs there now is judged by session, elsewhere.
 *
 * @param disposition the pin record, read strictly
 * @returns the workspace id, `undefined` when no record names a cmux-held chair, or the record's why when it is there
 *   and will not read — never `undefined` then, since an unreadable record could locate the chair in any tab
 */
export function recordedChairWorkspaceId({
  disposition,
}: {
  disposition: SupervisorPinDisposition;
}): Result<string | undefined, string> {
  const authority = decideSupervisor({ candidate: { kind: "not-asked" }, disposition });
  if (authority.kind === "unresolved") {
    return err(authority.why);
  }
  return ok(authority.kind === "held" ? pinnedCmuxWorkspaceId({ pin: authority.record }) : undefined);
}

/**
 * The recorded holder's session, when a readable record names one.
 *
 * @param authority what {@link decideSupervisor} decided
 * @returns the holder's visible session, or `undefined` for nobody or unresolved
 */
export function heldSupervisorSession({
  authority,
}: {
  authority: SupervisorAuthority;
}): VisibleSupervisorSession | undefined {
  return authority.kind === "held" ? authority.record.session : undefined;
}
