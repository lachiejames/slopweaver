/**
 * `cmux unpin`, as one critical section under the supervisor-pin lock (`../../../supervisor/pinLock.ts`): the lock is
 * the first effect it takes and is released in a `finally` on every path. The pin half is `./pinWorkspace.ts`.
 *
 * The flag is display and the record is the chair (`../../../supervisor/authority.ts`), so taking the flag down is
 * never by itself a reason to forget the record. An unpin forgets a record naming the workspace only when the caller IS
 * the recorded session, or the recorded session is measured gone; a live one, or one whose liveness will not read (a
 * Codex holder always), keeps its record, and the output names it and `cmux takeover`, the one way the seat moves
 * between two live sessions.
 *
 * The strict read under the lock decides, and nothing after it re-judges: no record forgets nothing; a record that
 * will not read is KEPT, because an unpin cannot tell whose it is, and the output names the way back; a record naming
 * another workspace, or an app session, is left; and a forget removes exactly the record that read decided on, or
 * nothing (`../../../sessions/supervisorPinStore.ts`'s `forgetSupervisorPin`). MEASURED by a review pass: an
 * unreadable record went to a forget whose lenient re-read could remove a live holder's record once it read again.
 *
 * Every effect is a seam, so a test drives each path with plain fakes and no socket; `./pin.ts` builds the real ones.
 */
import { err, ok, type Result } from "#lib/result.js";
import type { CmuxError } from "../../../cmux/errors.js";
import type { SessionHarnessError } from "../../../sessionHarness/errors.js";
import { cmuxHeldPin, type SupervisorPinRecord } from "../../../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import type { HoldSupervisorPinLock } from "../../../supervisor/pinLock.js";
import { UNREADABLE_RECORD_REPAIR } from "../../../supervisor/recordedChairHost.js";
import { type RecordedSessionLiveness, sessionKindLabel } from "../../../supervisor/reRecord.js";
import { sameSupervisorSession, type VisibleSupervisorSession } from "../../../supervisor/session.js";
import type { StaleRecordOutcome } from "./recordPin.js";

/** The effects `cmux unpin` takes, each injected. */
export interface CmuxWorkspaceUnpinDeps {
  /** Takes the supervisor-pin lock, before anything else. */
  readonly holdPinLock: HoldSupervisorPinLock;
  /** Resolves a named workspace to its id, or this process's own when none is named. */
  readonly targetWorkspaceId: (options: {
    workspaceRef: string | undefined;
  }) => Promise<Result<string, CmuxError | SessionHarnessError>>;
  /** The label to print for a workspace id: its session handle, or the id when it will not resolve. */
  readonly label: (options: { workspaceId: string }) => Promise<string>;
  readonly unpinWorkspace: (options: { workspaceId: string }) => Promise<Result<void, CmuxError>>;
  /** The visible session this process runs in, or `undefined` when it detected none. */
  readonly caller: VisibleSupervisorSession | undefined;
  /** Reads the pin record, under the lock this verb holds. */
  readonly readDisposition: () => SupervisorPinDisposition;
  /** Whether the recorded session still runs outside this process's own tree. */
  readonly recordedSessionLiveness: (options: { session: VisibleSupervisorSession }) => RecordedSessionLiveness;
  /** Removes exactly the record the strict read decided to forget, or nothing when the file no longer holds it. */
  readonly forgetRecord: (options: { decided: SupervisorPinRecord }) => StaleRecordOutcome;
}

/**
 * What became of the pin record: forgotten (or never naming the workspace), kept for a session not shown gone, or
 * kept because it would not read.
 */
type UnpinRecordOutcome =
  | { readonly kind: "forgot"; readonly stale: StaleRecordOutcome }
  | { readonly kind: "kept"; readonly recorded: VisibleSupervisorSession; readonly why: string }
  | { readonly kind: "kept-unread"; readonly why: string };

/** What `cmux unpin` did: the workspace it unpinned, and what became of a record naming it. */
export interface CmuxWorkspaceUnpinOutcome {
  readonly label: string;
  readonly record: UnpinRecordOutcome;
}

/**
 * The line `cmux unpin` prints when the flag came down but the record stays: which session it names, why it stayed,
 * and the one verb that moves the seat.
 *
 * @param recorded the session the record still names
 * @param why why it was not forgotten: still running, or its liveness unmeasured
 * @returns the line to print
 */
export function keptRecordLine({ recorded, why }: { recorded: VisibleSupervisorSession; why: string }): string {
  return (
    `cmux unpin: the flag is down but the supervisor pin record stays, still naming ${sessionKindLabel({ session: recorded })} ` +
    `as the supervisor — ${why}, and an unpin forgets the record only from that session or once it is measured ` +
    "gone; the seat moves to another session only by `slopweaver cmux takeover`"
  );
}

/**
 * The line `cmux unpin` prints when the flag came down but the record would not read, so it stays: an unpin cannot
 * tell whose it is, and the way back is the shared repair.
 *
 * @param why what the strict read reported
 * @returns the line to print
 */
export function keptUnreadRecordLine({ why }: { why: string }): string {
  return (
    "cmux unpin: the flag is down but the supervisor pin record stays: it would not read, so an unpin cannot tell " +
    `whose it is and forgets nothing (${why}); the way back: ${UNREADABLE_RECORD_REPAIR}`
  );
}

/**
 * Decide what an unpin does to the record, read STRICTLY under the lock: none forgets nothing; one that will not read
 * is kept; one that is not the cmux arm naming this workspace is left; one that is, is forgotten only for its own
 * session or a measured-gone one, and only that exact record.
 *
 * @param deps the injected effects
 * @param workspaceId the workspace just unpinned
 * @returns what became of the record
 */
function settleRecord({
  deps,
  workspaceId,
}: {
  deps: CmuxWorkspaceUnpinDeps;
  workspaceId: string;
}): UnpinRecordOutcome {
  const disposition = deps.readDisposition();
  if (disposition.kind === "absent") {
    return { kind: "forgot", stale: "absent" };
  }
  if (disposition.kind === "unreadable") {
    return { kind: "kept-unread", why: disposition.why };
  }
  const held = cmuxHeldPin({ pin: disposition.record });
  if (held === undefined || held.workspaceId !== workspaceId) {
    return { kind: "forgot", stale: "absent" };
  }
  const recorded = held.session;
  const isHolder = deps.caller !== undefined && sameSupervisorSession({ left: deps.caller, right: recorded });
  if (!isHolder) {
    const liveness = deps.recordedSessionLiveness({ session: recorded });
    if (liveness.kind === "alive") {
      return { kind: "kept", recorded, why: `it is still running (pid ${String(liveness.pid)}) outside this session` };
    }
    if (liveness.kind === "unmeasured") {
      return { kind: "kept", recorded, why: `whether it still runs is unmeasured (${liveness.why})` };
    }
  }
  return { kind: "forgot", stale: deps.forgetRecord({ decided: disposition.record }) };
}

/**
 * Unpin a cmux workspace under the supervisor-pin lock, and forget a pin record naming it when the caller holds it or
 * its session is measured gone. Idempotent: an already-unpinned workspace is a no-op success.
 *
 * @param workspaceRef the `--workspace` value, or `undefined` to unpin this process's own workspace
 * @param deps the injected effects
 * @returns the label unpinned and what became of the record, or the one line saying why nothing was
 */
export async function unpinCmuxWorkspace({
  deps,
  workspaceRef,
}: {
  deps: CmuxWorkspaceUnpinDeps;
  workspaceRef: string | undefined;
}): Promise<Result<CmuxWorkspaceUnpinOutcome, { readonly message: string }>> {
  const lock = deps.holdPinLock();
  if (lock.isErr()) {
    return err({ message: lock.error.message });
  }
  try {
    const target = await deps.targetWorkspaceId({ workspaceRef });
    if (target.isErr()) {
      return err({ message: target.error.message });
    }
    const label = await deps.label({ workspaceId: target.value });
    const unpinned = await deps.unpinWorkspace({ workspaceId: target.value });
    if (unpinned.isErr()) {
      return err({ message: unpinned.error.message });
    }
    return ok({ label, record: settleRecord({ deps, workspaceId: target.value }) });
  } finally {
    lock.value.release();
  }
}
