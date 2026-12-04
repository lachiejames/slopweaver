/**
 * The pure decisions behind `cmux takeover --to app:<id>`: the recorded cmux chair handing the seat to a desktop-app
 * session. The shell is `../cli/commands/cmux/takeoverToApp.ts`.
 *
 * A successor-run takeover cannot make this move. The app's process cannot read cmux, so it cannot locate a cmux
 * chair, unpin it or close it (`./takeoverSeat.ts`'s `resolveAppPredecessorPastUnreadableCmux`). The chair the pin
 * record names can do all three, so here the CALLER is the predecessor and the successor is named. Every gate a
 * successor-run takeover owes still runs. The successor's own two gates are read about it rather than by it:
 * its sweep from the app's picture of it, and its owner-turn receipts under the session its claim names
 * (`./successorClaim.ts`). The predecessor's run must read terminal exactly as before.
 *
 * Only an app session bound to one open ledger row, whose handover doc is live and `role: supervisor`, can be named.
 * Anything else refuses, the typed Messenger card or a worker seat included.
 */
import { err, ok, type Result } from "#lib/result.js";
import type { CmuxWorkspaceSummary } from "../cmux/client.js";
import { APP_SESSION_HANDLE_PREFIX } from "../sessionHarness/appProtocol.js";
import { isBareSessionId } from "../sessions/liveSessionStore.js";
import type { SessionItem } from "../sessions/session.js";
import { cmuxHeldPin, supervisorPinLabel } from "../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { appPinLabel } from "./appPin.js";
import { decideSupervisor } from "./authority.js";
import { supervisorSessionLabel, type VisibleSupervisorSession } from "./session.js";
import type { AppSuccessorClaim } from "./successorClaim.js";
import type { SuccessorClaimDisposition } from "./successorClaimStore.js";
import { appSessionLedgerRow } from "./takeoverSeat.js";

/** Why the recorded cmux chair may not hand the seat to the named app session. */
export type DirectedTakeoverError =
  | { readonly code: "INVALID_TARGET"; readonly message: string }
  | { readonly code: "CALLER_NOT_RECORDED"; readonly message: string }
  | { readonly code: "PIN_RECORD_UNREADABLE"; readonly message: string }
  | { readonly code: "NO_SUCCESSOR_CLAIM"; readonly message: string }
  | { readonly code: "SUCCESSOR_ROW_UNMATCHED"; readonly message: string }
  | { readonly code: "SUCCESSOR_NOT_SUPERVISOR"; readonly message: string };

/** The one constructor per refusal. */
export const DirectedTakeoverErrors = {
  callerNotRecorded: ({ why }: { why: string }): DirectedTakeoverError => ({
    code: "CALLER_NOT_RECORDED",
    message: `only the cmux chair the supervisor pin record names hands the seat over with --to, and ${why}`,
  }),
  invalidTarget: ({ text }: { text: string }): DirectedTakeoverError => ({
    code: "INVALID_TARGET",
    message: `--to takes an app session handle, app:<id>, and "${text}" is not one`,
  }),
  noClaim: ({ label, why }: { label: string; why: string }): DirectedTakeoverError => ({
    code: "NO_SUCCESSOR_CLAIM",
    message: `${label} has no successor claim (${why}) — the successor runs \`slopweaver cmux takeover\` itself first, which records the claim once the app vouches for it`,
  }),
  notSupervisor: ({ label, why }: { label: string; why: string }): DirectedTakeoverError => ({
    code: "SUCCESSOR_NOT_SUPERVISOR",
    message: `${label} is not a supervisor seat: ${why}`,
  }),
  pinRecordUnreadable: ({ why }: { why: string }): DirectedTakeoverError => ({
    code: "PIN_RECORD_UNREADABLE",
    message: `the supervisor pin record is unreadable (${why}), so whether this session holds the seat cannot be told — repair or remove it by hand first`,
  }),
  rowUnmatched: ({ label, why }: { label: string; why: string }): DirectedTakeoverError => ({
    code: "SUCCESSOR_ROW_UNMATCHED",
    message: `${label} answers to no single ledger row (${why}), so it cannot be confirmed a supervisor seat`,
  }),
} as const;

/**
 * Parse `--to`'s value: exactly `app:<id>` with a bare id.
 *
 * @param text the flag's value
 * @returns the app session id, or the refusal
 */
export function parseDirectedTakeoverTarget({ text }: { text: string }): Result<string, DirectedTakeoverError> {
  if (!text.startsWith(APP_SESSION_HANDLE_PREFIX)) {
    return err(DirectedTakeoverErrors.invalidTarget({ text }));
  }
  const appSessionId = text.slice(APP_SESSION_HANDLE_PREFIX.length);
  if (!isBareSessionId({ sessionId: appSessionId })) {
    return err(DirectedTakeoverErrors.invalidTarget({ text }));
  }
  return ok(appSessionId);
}

/**
 * Gate (b) with the caller as the predecessor: the supervisor pin record names THIS session (host and id) in THIS
 * workspace. cmux's `pinned` flags are never read: a flag with no record behind it makes no chair, and a stale flag
 * elsewhere blocks nothing.
 *
 * @param callerWorkspaceId the workspace this process runs inside
 * @param callerSession the visible session this process runs
 * @param disposition the supervisor pin record, read strictly
 * @param workspaces every live cmux workspace, to locate the caller's own listing
 * @returns the caller's workspace as cmux reports it, or the refusal
 */
export function resolveDirectedCmuxPredecessor({
  callerWorkspaceId,
  callerSession,
  disposition,
  workspaces,
}: {
  callerWorkspaceId: string;
  callerSession: VisibleSupervisorSession;
  disposition: SupervisorPinDisposition;
  workspaces: readonly CmuxWorkspaceSummary[];
}): Result<CmuxWorkspaceSummary, DirectedTakeoverError> {
  const authority = decideSupervisor({ candidate: { kind: "session", session: callerSession }, disposition });
  if (authority.kind === "unresolved") {
    return err(DirectedTakeoverErrors.pinRecordUnreadable({ why: authority.why }));
  }
  if (authority.kind === "nobody") {
    return err(DirectedTakeoverErrors.callerNotRecorded({ why: "no supervisor pin record names a session" }));
  }
  const label = supervisorPinLabel({ pin: authority.record });
  if (authority.relation !== "same-session") {
    const named = supervisorSessionLabel({ session: authority.record.session });
    return err(DirectedTakeoverErrors.callerNotRecorded({ why: `the record names session ${named} at ${label}` }));
  }
  if (cmuxHeldPin({ pin: authority.record })?.workspaceId !== callerWorkspaceId) {
    return err(
      DirectedTakeoverErrors.callerNotRecorded({
        why: `the record names this session at ${label}, not this workspace`,
      }),
    );
  }
  const own = workspaces.find((workspace) => workspace.workspaceId === callerWorkspaceId);
  if (own === undefined) {
    return err(DirectedTakeoverErrors.callerNotRecorded({ why: "cmux does not list this workspace" }));
  }
  return ok(own);
}

/**
 * The claim that names the successor's visible session: present, readable, for exactly the named app session, and
 * never the caller's own session, whose receipts and transcript would otherwise pass for the successor's.
 *
 * @param appSessionId the app session `--to` names
 * @param callerSessionId the visible session running the handover
 * @param disposition the claim file, read strictly
 * @returns the claim, or the refusal telling the successor to record one
 */
export function directedSuccessorClaim({
  appSessionId,
  callerSessionId,
  disposition,
}: {
  appSessionId: string;
  callerSessionId: string;
  disposition: SuccessorClaimDisposition;
}): Result<AppSuccessorClaim, DirectedTakeoverError> {
  const label = appPinLabel({ appSessionId });
  if (disposition.kind === "absent") {
    return err(DirectedTakeoverErrors.noClaim({ label, why: "none is recorded" }));
  }
  if (disposition.kind === "unreadable") {
    return err(DirectedTakeoverErrors.noClaim({ label, why: disposition.why }));
  }
  if (disposition.claim.appSessionId !== appSessionId) {
    const claimed = appPinLabel({ appSessionId: disposition.claim.appSessionId });
    return err(DirectedTakeoverErrors.noClaim({ label, why: `the recorded claim is ${claimed}'s` }));
  }
  if (disposition.claim.session.id === callerSessionId) {
    return err(DirectedTakeoverErrors.noClaim({ label, why: "the recorded claim names this session, the caller" }));
  }
  return ok(disposition.claim);
}

/**
 * The successor's one open ledger row and the handover slug it runs, so its doc's role can be read.
 *
 * @param rows the folded session ledger
 * @param appSessionId the app session `--to` names
 * @param directory its working directory as the app resolved it live
 * @param canonicalDir resolves a directory to one spelling
 * @returns the row and its slug, or the refusal
 */
export function directedSuccessorRow({
  rows,
  appSessionId,
  directory,
  canonicalDir,
}: {
  rows: readonly SessionItem[];
  appSessionId: string;
  directory: string;
  canonicalDir: (input: { dir: string }) => string;
}): Result<{ readonly row: SessionItem; readonly slug: string }, DirectedTakeoverError> {
  const label = appPinLabel({ appSessionId });
  const found = appSessionLedgerRow({ appSessionId, canonicalDir, directory, rows });
  if ("unmatched" in found) {
    return err(DirectedTakeoverErrors.rowUnmatched({ label, why: found.unmatched }));
  }
  const { slug } = found;
  if (slug === undefined) {
    return err(DirectedTakeoverErrors.notSupervisor({ label, why: "its ledger row names no handover slug" }));
  }
  return ok({ row: found, slug });
}

/** The successor's handover doc as the shell read it by exact slug. */
export type DirectedSuccessorDoc =
  | { readonly kind: "doc"; readonly archived: boolean; readonly role: string | undefined }
  | { readonly kind: "none" }
  | { readonly kind: "unreadable"; readonly why: string };

/**
 * Whether the successor's doc makes it a supervisor seat: live, readable, and `role: supervisor`.
 *
 * @param appSessionId the app session `--to` names
 * @param slug the handover slug its ledger row runs
 * @param doc the doc read by that exact slug
 * @returns ok, or the refusal naming what the doc said
 */
export function directedSuccessorRole({
  appSessionId,
  slug,
  doc,
}: {
  appSessionId: string;
  slug: string;
  doc: DirectedSuccessorDoc;
}): Result<void, DirectedTakeoverError> {
  const label = appPinLabel({ appSessionId });
  if (doc.kind === "none") {
    return err(DirectedTakeoverErrors.notSupervisor({ label, why: `no handover doc is named ${slug}` }));
  }
  if (doc.kind === "unreadable") {
    return err(DirectedTakeoverErrors.notSupervisor({ label, why: `${slug}'s doc would not read: ${doc.why}` }));
  }
  if (doc.archived) {
    return err(DirectedTakeoverErrors.notSupervisor({ label, why: `${slug}'s doc is archived` }));
  }
  if (doc.role !== "supervisor") {
    return err(DirectedTakeoverErrors.notSupervisor({ label, why: `${slug}'s doc does not carry role: supervisor` }));
  }
  return ok(undefined);
}

/**
 * What `--to --dry-run` says the move would do, in the order it does it.
 *
 * @param predecessorRef the caller's own workspace ref
 * @param predecessorSlug the caller's handover slug
 * @param appSessionId the successor
 * @returns the one line
 */
export function directedTakeoverDryRunLine({
  predecessorRef,
  predecessorSlug,
  appSessionId,
}: {
  predecessorRef: string;
  predecessorSlug: string;
  appSessionId: string;
}): string {
  const label = appPinLabel({ appSessionId });
  return (
    `cmux takeover: --dry-run — would record ${label} as the supervisor, unpin ${predecessorRef}, close ` +
    `${predecessorSlug}'s board row and ledger row, then force-close ${predecessorRef} last`
  );
}
