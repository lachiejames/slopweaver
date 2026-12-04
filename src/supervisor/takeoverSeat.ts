/**
 * The host-neutral decisions `slopweaver cmux takeover` makes before anything moves: which predecessor holds the
 * supervisor seat, whether an app-hosted successor's sweep is armed, and which ledger row an app predecessor answers
 * to. Pure: the verb (`../cli/commands/cmux/takeover.ts`) reads cmux, the app and the files, and hands them here.
 *
 * ## The record names the predecessor
 *
 * The predecessor is the session the supervisor pin record names (`./authority.ts`'s `decideSupervisor`), matched on
 * host and session id; cmux's `pinned` flag is display and is never read here. The record's location only LOCATES that
 * session: a cmux record's workspace id finds the workspace in cmux's listing, pinned or not, and an app record's id
 * is resolved live through the app. So a flag cmux restored on relaunch, or one a hand `cmux pin` set, with no record
 * behind it, is no predecessor at all; and no record means no predecessor, whatever cmux shows. A record that will not
 * read refuses, because it could name anyone.
 *
 * A record naming the caller's own session is nothing to take over. A record naming ANOTHER session at the caller's
 * own location — the same workspace or app session, under a new session id — is a re-record, which `cmux pin` does
 * (`./reRecord.ts`), never a takeover.
 *
 * ## When cmux cannot be read
 *
 * An app record names a session cmux has nothing to say about, so an app caller over an app record goes ahead without
 * cmux: a chair the desktop app restarts can take over while cmux refuses the app's child its socket. A cmux record
 * cannot be located or closed without cmux, so it refuses. Every verb that reads the seat and moves it — both arms of
 * `cmux pin`, `cmux unpin` and the takeover itself — holds the supervisor-pin lock (`./pinLock.ts`) from that read to
 * its last write.
 *
 * ## A chair whose host no longer holds it
 *
 * A record naming a cmux workspace cmux no longer lists at all is a GONE predecessor, resolved as such rather than as
 * no predecessor, so a dead chair's seat can still be taken. Gone is a claim about the host only; the verb still owes
 * gate (c), the chair's own run reaching a terminal phase (`./gonePredecessor.ts`). A workspace cmux still lists is
 * live, pinned or not.
 */
import { err, ok, type Result } from "#lib/result.js";
import type { CmuxWorkspaceSummary } from "../cmux/client.js";
import { describeTranscriptLeg, SWEEP_ARM_TOOL_NAME, type TranscriptLeg } from "../cmux/takeover.js";
import type { AppSessionPicture } from "../sessionHarness/pictureWire.js";
import type { SessionItem } from "../sessions/session.js";
import {
  type AppSupervisorPinRecord,
  appHeldPin,
  type CmuxSupervisorPinRecord,
  cmuxHeldPin,
  type SupervisorPinRecord,
  supervisorPinLabel,
} from "../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { appPinLabel } from "./appPin.js";
import { decideSupervisor } from "./authority.js";
import { supervisorSessionLabel, type VisibleSupervisorSession } from "./session.js";

/** The session taking the seat: a cmux workspace, or an app session the app has vouched for. */
export type TakeoverCaller =
  { readonly kind: "cmux"; readonly workspaceId: string } | { readonly kind: "app"; readonly appSessionId: string };

/**
 * The predecessor the record names, before an app one is resolved live: its cmux workspace as cmux lists it, its app
 * record, or a cmux record whose workspace cmux no longer lists.
 */
export type TakeoverPredecessorChoice =
  | { readonly kind: "cmux"; readonly workspace: CmuxWorkspaceSummary; readonly pin: CmuxSupervisorPinRecord }
  | { readonly kind: "app"; readonly pin: AppSupervisorPinRecord }
  | { readonly kind: "gone-cmux"; readonly pin: CmuxSupervisorPinRecord };

/** Why no predecessor can be taken over. */
export type TakeoverResolutionError =
  | { readonly code: "NO_PREDECESSOR"; readonly message: string }
  | { readonly code: "PREDECESSOR_IS_CALLER"; readonly message: string }
  | { readonly code: "PREDECESSOR_AT_CALLER"; readonly message: string }
  | { readonly code: "PIN_RECORD_UNREADABLE"; readonly message: string }
  | { readonly code: "CMUX_UNREADABLE"; readonly message: string }
  | { readonly code: "APP_PREDECESSOR_NOT_LIVE"; readonly message: string }
  | { readonly code: "APP_PREDECESSOR_ROW_UNMATCHED"; readonly message: string }
  | { readonly code: "GONE_PREDECESSOR_ROW_UNMATCHED"; readonly message: string }
  | { readonly code: "GONE_PREDECESSOR_UNCONFIRMED"; readonly message: string };

/** The one constructor per refusal, so every line names its case in the same words. */
export const TakeoverResolutionErrors = {
  appNotLive: ({ label, why }: { label: string; why: string }): TakeoverResolutionError => ({
    code: "APP_PREDECESSOR_NOT_LIVE",
    message: `the supervisor pin record names ${label}, but the desktop app could not resolve it — ${why}`,
  }),
  appRowUnmatched: ({ label, why }: { label: string; why: string }): TakeoverResolutionError => ({
    code: "APP_PREDECESSOR_ROW_UNMATCHED",
    message: `${label} answers to no single ledger row (${why}), so its run cannot be confirmed finished — confirm by hand before closing it`,
  }),
  atCaller: ({ label, session }: { label: string; session: VisibleSupervisorSession }): TakeoverResolutionError => ({
    code: "PREDECESSOR_AT_CALLER",
    message:
      `the supervisor pin record names session ${supervisorSessionLabel({ session })} at ${label}, this session's own ` +
      "location, under another session id — that is a re-record, not a takeover: run `slopweaver cmux pin` here",
  }),
  cmuxUnreadable: ({
    label,
    needs,
    why,
  }: {
    label: string;
    /** Which side needed cmux: the recorded cmux predecessor, or the cmux caller taking the seat. */
    needs: "recorded-workspace" | "caller-workspace";
    why: string;
  }): TakeoverResolutionError => {
    const blocked =
      needs === "recorded-workspace"
        ? `the supervisor pin record names ${label}, a cmux workspace, which cannot be located or closed without it`
        : `the supervisor pin record names ${label}, and this cmux session cannot seat itself without it`;
    return {
      code: "CMUX_UNREADABLE",
      message:
        `cmux could not be read (${why}), and ${blocked} — only an app session taking over from an app record goes ` +
        "ahead without cmux; nothing moved",
    };
  },
  goneRowUnmatched: ({ label, why }: { label: string; why: string }): TakeoverResolutionError => ({
    code: "GONE_PREDECESSOR_ROW_UNMATCHED",
    message: `the supervisor pin record names ${label}, which its host no longer holds, but it answers to no single ledger row (${why}), so its run cannot be confirmed finished — repair the record by hand first`,
  }),
  goneUnconfirmed: ({ label, why }: { label: string; why: string }): TakeoverResolutionError => ({
    code: "GONE_PREDECESSOR_UNCONFIRMED",
    message: `the supervisor pin record names ${label}, which the everyday inventory does not list, but cmux's strict inventory cannot confirm it gone (${why}) — nothing moved`,
  }),
  isCaller: ({ label }: { label: string }): TakeoverResolutionError => ({
    code: "PREDECESSOR_IS_CALLER",
    message: `the supervisor pin record already names this session, at ${label} — nothing to take over`,
  }),
  none: (): TakeoverResolutionError => ({
    code: "NO_PREDECESSOR",
    message:
      "no supervisor pin record names a session, so there is no predecessor to take over from — a cmux pin with no " +
      "record names nobody; record this session with `slopweaver cmux pin`",
  }),
  unreadable: ({ why }: { why: string }): TakeoverResolutionError => ({
    code: "PIN_RECORD_UNREADABLE",
    message: `the supervisor pin record is unreadable (${why}), so who holds the seat cannot be told — repair or remove the record by hand first`,
  }),
} as const;

/**
 * Whether the record's location is the caller's own: the same cmux workspace id, or the same app session id.
 *
 * @returns true when the record locates its session exactly where the caller is
 */
function recordAtCaller({ record, caller }: { record: SupervisorPinRecord; caller: TakeoverCaller }): boolean {
  if (caller.kind === "cmux") {
    return cmuxHeldPin({ pin: record })?.workspaceId === caller.workspaceId;
  }
  return appHeldPin({ pin: record })?.appSessionId === caller.appSessionId;
}

/**
 * The record that names a predecessor other than the caller, or the refusal: no record, an unreadable one, one naming
 * the caller's own session, or one naming another session at the caller's own location (a re-record).
 *
 * @returns the readable record naming another session somewhere else
 */
function recordedPredecessor({
  disposition,
  caller,
  session,
}: {
  disposition: SupervisorPinDisposition;
  caller: TakeoverCaller;
  session: VisibleSupervisorSession;
}): Result<SupervisorPinRecord, TakeoverResolutionError> {
  const authority = decideSupervisor({ candidate: { kind: "session", session }, disposition });
  if (authority.kind === "nobody") {
    return err(TakeoverResolutionErrors.none());
  }
  if (authority.kind === "unresolved") {
    return err(TakeoverResolutionErrors.unreadable({ why: authority.why }));
  }
  const label = supervisorPinLabel({ pin: authority.record });
  if (authority.relation === "same-session") {
    return err(TakeoverResolutionErrors.isCaller({ label }));
  }
  if (recordAtCaller({ caller, record: authority.record })) {
    return err(TakeoverResolutionErrors.atCaller({ label, session: authority.record.session }));
  }
  return ok(authority.record);
}

/**
 * Resolve which predecessor to take over from: the session the record names, located by the record.
 *
 * @param workspaces every live cmux workspace; their `pinned` flags are never read
 * @param disposition the supervisor pin record, read strictly
 * @param caller where the session taking the seat runs
 * @param session the session taking the seat, so a record already naming it refuses
 * @returns the predecessor, or the refusal naming why there is none to take over
 */
export function resolveTakeoverPredecessor({
  workspaces,
  disposition,
  caller,
  session,
}: {
  workspaces: readonly CmuxWorkspaceSummary[];
  disposition: SupervisorPinDisposition;
  caller: TakeoverCaller;
  session: VisibleSupervisorSession;
}): Result<TakeoverPredecessorChoice, TakeoverResolutionError> {
  const recorded = recordedPredecessor({ caller, disposition, session });
  if (recorded.isErr()) {
    return err(recorded.error);
  }
  const app = appHeldPin({ pin: recorded.value });
  if (app !== undefined) {
    return ok({ kind: "app", pin: app });
  }
  const cmux = cmuxHeldPin({ pin: recorded.value });
  if (cmux === undefined) {
    return err(TakeoverResolutionErrors.none());
  }
  const listed = workspaces.find((workspace) => workspace.workspaceId === cmux.workspaceId);
  return ok(listed === undefined ? { kind: "gone-cmux", pin: cmux } : { kind: "cmux", pin: cmux, workspace: listed });
}

/**
 * The predecessor when cmux could not be read at all: an app record names a session cmux has nothing to say about,
 * so an app caller takes over from it through the app alone; a cmux record cannot be located or closed, and a cmux
 * caller cannot pin itself, so both refuse.
 *
 * @param caller where the session taking the seat runs
 * @param session the session taking the seat
 * @param disposition the supervisor pin record, read strictly
 * @param cmuxWhy what cmux's failed listing said, carried into the refusal
 * @returns the app predecessor the record names, or the refusal naming why cmux was needed
 */
export function resolveAppPredecessorPastUnreadableCmux({
  caller,
  session,
  disposition,
  cmuxWhy,
}: {
  caller: TakeoverCaller;
  session: VisibleSupervisorSession;
  disposition: SupervisorPinDisposition;
  cmuxWhy: string;
}): Result<{ readonly kind: "app"; readonly pin: AppSupervisorPinRecord }, TakeoverResolutionError> {
  const recorded = recordedPredecessor({ caller, disposition, session });
  if (recorded.isErr()) {
    return err(recorded.error);
  }
  const app = appHeldPin({ pin: recorded.value });
  if (caller.kind !== "app" || app === undefined) {
    return err(
      TakeoverResolutionErrors.cmuxUnreadable({
        label: supervisorPinLabel({ pin: recorded.value }),
        needs: app === undefined ? "recorded-workspace" : "caller-workspace",
        why: cmuxWhy,
      }),
    );
  }
  return ok({ kind: "app", pin: app });
}

/** What an app-hosted caller's own picture says about its sweep. */
export type AppSweepLeg =
  | { readonly kind: "witnessed"; readonly where: "in flight" | "completed" }
  /** Not in the picture. Never a negative over the session's life: the picture keeps only the newest ended calls. */
  | { readonly kind: "not-seen"; readonly why: string }
  /** The picture could not be read, or names a different session than the one the app vouched for. */
  | { readonly kind: "unread"; readonly why: string };

/**
 * Whether the caller's own app picture shows it called the sweep-arming tool.
 *
 * @param picture the picture the app answered for the caller's own handle
 * @param appSessionId the app session the app vouched this process runs in
 * @returns witnessed with where it was seen, not-seen with why that proves nothing, or unread when the picture is
 * another session's
 */
export function appSweepLeg({
  picture,
  appSessionId,
}: {
  picture: AppSessionPicture;
  appSessionId: string;
}): AppSweepLeg {
  if (picture.session.sessionId !== appSessionId) {
    return { kind: "unread", why: `the picture names app:${picture.session.sessionId}, not this session` };
  }
  const { facts } = picture;
  if (facts.inFlight.some((fact) => fact.name === SWEEP_ARM_TOOL_NAME)) {
    return { kind: "witnessed", where: "in flight" };
  }
  if (facts.lastCompleted.some((fact) => fact.name === SWEEP_ARM_TOOL_NAME)) {
    return { kind: "witnessed", where: "completed" };
  }
  const dropped =
    facts.droppedActivityEvents > 0 ? `, and ${String(facts.droppedActivityEvents)} activity report(s) dropped` : "";
  return {
    kind: "not-seen",
    why:
      `no ${SWEEP_ARM_TOOL_NAME} among ${String(facts.inFlight.length)} call(s) in flight and the last ` +
      `${String(facts.lastCompleted.length)} ended${dropped}; the picture keeps only the newest ended calls`,
  };
}

/** The app caller's gate (a) verdict: the witness that decided it, or the refusal naming both legs. */
export type AppSweepGateOutcome =
  { readonly armed: true; readonly witness: string } | { readonly armed: false; readonly refusal: string };

/** The picture leg in words, for the step line and the refusal. */
function describeAppSweepLeg({ leg }: { leg: AppSweepLeg }): string {
  switch (leg.kind) {
    case "witnessed":
      return `${SWEEP_ARM_TOOL_NAME} ${leg.where} in the app's picture`;
    case "not-seen":
      return leg.why;
    case "unread":
      return `not read: ${leg.why}`;
  }
}

/**
 * Fold an app caller's two legs: its app picture first, then its transcript, which is read only when the picture
 * did not witness. Either witness passes; neither refuses, naming both.
 *
 * @param picture the picture leg
 * @param transcript the transcript leg, absent only beside a witnessing picture
 * @returns the verdict
 */
export function appSweepGateOutcome({
  picture,
  transcript,
}: {
  picture: AppSweepLeg;
  transcript: TranscriptLeg | undefined;
}): AppSweepGateOutcome {
  const pictureText = describeAppSweepLeg({ leg: picture });
  const transcriptText =
    transcript === undefined ? "not read, the app's picture decided" : describeTranscriptLeg({ leg: transcript });
  if (picture.kind === "witnessed") {
    return { armed: true, witness: `${pictureText}; transcript: ${transcriptText}` };
  }
  if (transcript?.kind === "witnessed") {
    return { armed: true, witness: `${transcriptText}; app picture: ${pictureText}` };
  }
  return {
    armed: false,
    refusal:
      `neither this session's app picture nor its transcript shows a ${SWEEP_ARM_TOOL_NAME} call yet — arm the § 7 ` +
      `sweep before taking over the pin — app picture: ${pictureText}; transcript: ${transcriptText}`,
  };
}

/**
 * The ONE open ledger row an app predecessor answers to: matched by its exact app session id, hosted by the app,
 * and recorded in the directory the app reports the session in now. Step 5's close names that id and the row's
 * spawn instant, so exactly one open row carrying the id is what keeps the close from reaching a sibling.
 *
 * @param rows the folded session ledger, any status
 * @param appSessionId the predecessor's app session id
 * @param directory the predecessor's working directory as the app resolved it live
 * @param canonicalDir resolves a directory to one spelling, so a symlinked root still matches
 * @returns the row, or why no single row answers
 */
export function appPredecessorLedgerRow({
  rows,
  appSessionId,
  directory,
  canonicalDir,
}: {
  rows: readonly SessionItem[];
  appSessionId: string;
  directory: string;
  canonicalDir: (input: { dir: string }) => string;
}): Result<SessionItem & { readonly sessionId: string }, TakeoverResolutionError> {
  const found = appSessionLedgerRow({ appSessionId, canonicalDir, directory, rows });
  if ("unmatched" in found) {
    return err(
      TakeoverResolutionErrors.appRowUnmatched({ label: appPinLabel({ appSessionId }), why: found.unmatched }),
    );
  }
  return ok(found);
}

/**
 * The ONE open ledger row an app session answers to, whichever side of a takeover it is on: its exact app session
 * id, hosted by the app, recorded in the directory the app reports the session in now. It answers the reason rather
 * than an error, because each side words its own refusal around it.
 *
 * @param rows the folded session ledger, any status
 * @param appSessionId which session the row must carry
 * @param directory its working directory as the app resolved it live
 * @param canonicalDir resolves a directory to one spelling, so a symlinked root still matches
 * @returns the row, or why no single row answers
 */
export function appSessionLedgerRow({
  rows,
  appSessionId,
  directory,
  canonicalDir,
}: {
  rows: readonly SessionItem[];
  appSessionId: string;
  directory: string;
  canonicalDir: (input: { dir: string }) => string;
}): (SessionItem & { readonly sessionId: string }) | { readonly unmatched: string } {
  const open = rows.filter((row) => row.status === "open" && row.sessionId === appSessionId);
  if (open.some((row) => row.harness !== "app")) {
    return { unmatched: "an open row carries its id under another host" };
  }
  const row = open[0];
  if (row === undefined || open.length > 1) {
    return { unmatched: `${String(open.length)} open rows carry its id` };
  }
  if (row.cwd === undefined || canonicalDir({ dir: row.cwd }) !== canonicalDir({ dir: directory })) {
    return { unmatched: `its row was recorded in another directory than the app reports it in now (${directory})` };
  }
  return { ...row, sessionId: appSessionId };
}
