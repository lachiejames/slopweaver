/**
 * The cmux arm of `cmux pin`, as one critical section under the supervisor-pin lock (`../../../supervisor/pinLock.ts`);
 * `cmux unpin` is `./unpinWorkspace.ts`, under the same lock.
 *
 * The lock is the first effect it takes and is released in a `finally` on every path: no target is resolved, no
 * workspace listed, no record read and nothing pinned, unpinned or written before it is held. So the inventory, the
 * record check, the cmux pin and the record write are one step against any other Slopweaver verb moving the seat
 * from the same home.
 *
 * `cmux pin` pins ONLY the caller's own workspace. The record names a vendor session, and this process can prove only
 * its own, so `--workspace <other>` is refused before any cmux write. The record decides
 * (`../../../supervisor/pinPlan.ts`); cmux's flag is display, so a flag elsewhere neither refuses the pin nor names a
 * holder, and is taken down once the record is durable. A record write that fails rolls the just-set flag back, so no
 * flag is left that the record does not stand behind.
 *
 * Every effect is a seam, so a test drives each path with plain fakes and no socket; `./pin.ts` builds the real ones.
 */
import { err, ok, type Result } from "#lib/result.js";
import type { RuntimeLockError } from "../../../admit/runtimeLock.js";
import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import type { CmuxError } from "../../../cmux/errors.js";
import { listedPinTarget, type PinRefusal, stalePinnedElsewhere } from "../../../cmux/pin.js";
import type { SessionHarnessError } from "../../../sessionHarness/errors.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import type { HoldSupervisorPinLock } from "../../../supervisor/pinLock.js";
import { type PinPlan, type PinPlanError, supervisorPinPlan } from "../../../supervisor/pinPlan.js";
import { type RecordedSessionLiveness, type ReRecordError, reRecordVerdict } from "../../../supervisor/reRecord.js";
import {
  type SupervisorSessionDetection,
  supervisorSessionProblem,
  type VisibleSupervisorSession,
} from "../../../supervisor/session.js";
import type { ActiveSupervisorDetection } from "./recordPin.js";

/** `--workspace` named a workspace other than the caller's own. */
export interface PinOtherWorkspaceError {
  readonly code: "PIN_OTHER_WORKSPACE";
  readonly message: string;
}

/** This process names no single visible session, so there is none to record. */
export interface PinNoSessionError {
  readonly code: "PIN_NO_SESSION";
  readonly message: string;
}

/** The record would not write; the flag this pin set was rolled back, or the rollback failed too. */
export interface PinRecordWriteError {
  readonly code: "PIN_RECORD_WRITE_FAILED";
  readonly message: string;
}

/** The pin's own failures, beside the shared ones the union below carries. */
type PinWorkspaceError = PinNoSessionError | PinOtherWorkspaceError | PinRecordWriteError;

/** Each {@link PinWorkspaceError}, built with its message. */
export const PinWorkspaceErrors = {
  noSession: ({ problem }: { problem: string }): PinNoSessionError => ({
    code: "PIN_NO_SESSION",
    message: `nothing pinned — ${problem}`,
  }),
  otherWorkspace: ({ workspaceRef }: { workspaceRef: string }): PinOtherWorkspaceError => ({
    code: "PIN_OTHER_WORKSPACE",
    message:
      `refused to pin ${workspaceRef}: the supervisor is the vendor session the pin record names, and this process ` +
      "cannot prove which session runs in another workspace — run `slopweaver cmux pin` from inside that workspace, " +
      "or move the seat with `slopweaver cmux takeover`",
  }),
  recordWriteFailed: ({
    why,
    ref,
    rollback,
  }: {
    why: string;
    ref: string;
    rollback: "unpinned" | "left-as-found" | { readonly failed: string };
  }): PinRecordWriteError => {
    let after = `${ref} was already pinned before this run, so its flag is left as it was found`;
    if (rollback === "unpinned") {
      after = `the flag this run set on ${ref} was taken down again`;
    } else if (typeof rollback === "object") {
      after =
        `taking the flag this run set on ${ref} down again failed too (${rollback.failed}), so that flag is stale and ` +
        `names nobody — clear it with \`slopweaver cmux unpin --workspace ${ref}\``;
    }
    return { code: "PIN_RECORD_WRITE_FAILED", message: `nothing recorded — ${why}; ${after}` };
  },
} as const;

/** Why the cmux arm of `cmux pin` pinned nothing. */
export type CmuxWorkspacePinError =
  CmuxError | PinPlanError | PinRefusal | PinWorkspaceError | ReRecordError | RuntimeLockError | SessionHarnessError;

/** The effects the cmux arm of `cmux pin` takes, each injected. */
export interface CmuxWorkspacePinDeps {
  /** Takes the supervisor-pin lock, before anything else. */
  readonly holdPinLock: HoldSupervisorPinLock;
  /** The visible session this process runs in, detected once at the verb's boundary. */
  readonly detection: SupervisorSessionDetection;
  /** Resolves a named workspace to its id, or this process's own when none is named. Reads only. */
  readonly targetWorkspaceId: (options: {
    workspaceRef: string | undefined;
  }) => Promise<Result<string, CmuxError | SessionHarnessError>>;
  /** Every workspace cmux lists, pinned or not. */
  readonly listWorkspaces: () => Promise<Result<readonly CmuxWorkspaceSummary[], SessionHarnessError>>;
  /** The pin record, read strictly. */
  readonly readDisposition: () => SupervisorPinDisposition;
  /** Whether the session a re-record would replace still runs anywhere but this caller's own process tree. */
  readonly recordedSessionLiveness: (options: { session: VisibleSupervisorSession }) => RecordedSessionLiveness;
  readonly pinWorkspace: (options: { workspaceId: string }) => Promise<Result<void, CmuxError>>;
  readonly unpinWorkspace: (options: { workspaceId: string }) => Promise<Result<void, CmuxError>>;
  /** Writes the record naming this session in its own workspace, atomically, or says why it would not. */
  readonly recordPin: (options: {
    workspaceId: string;
    workspaceRef: string;
    detection: ActiveSupervisorDetection;
    nowIso: string;
    rerecordedFrom: VisibleSupervisorSession | undefined;
  }) => Result<void, string>;
  readonly nowIso: () => string;
}

/** A stale flag elsewhere that would not come down: display only, so a warning rather than a failure. */
interface UnclearedFlag {
  readonly ref: string;
  readonly why: string;
}

/** What the cmux arm of `cmux pin` did. */
export interface CmuxWorkspacePinOutcome {
  /** The caller's own workspace, now pinned and recorded. */
  readonly ref: string;
  readonly plan: PinPlan;
  /** The session the record names now — the caller's. */
  readonly session: VisibleSupervisorSession;
  /** Refs of stale flags elsewhere this pin took down. */
  readonly cleared: readonly string[];
  readonly uncleared: readonly UnclearedFlag[];
}

/**
 * Pin the caller's own cmux workspace and record its session as the supervisor, under the supervisor-pin lock.
 *
 * @param workspaceRef the `--workspace` value; anything but the caller's own workspace is refused before any write
 * @param deps the injected effects
 * @returns the ref pinned, the plan performed and the stale flags it cleared, or the typed refusal
 */
export async function pinCmuxWorkspace({
  deps,
  workspaceRef,
}: {
  deps: CmuxWorkspacePinDeps;
  workspaceRef: string | undefined;
}): Promise<Result<CmuxWorkspacePinOutcome, CmuxWorkspacePinError>> {
  const lock = deps.holdPinLock();
  if (lock.isErr()) {
    return err(lock.error);
  }
  try {
    return await pinOwnWorkspaceHeld({ deps, workspaceRef });
  } finally {
    lock.value.release();
  }
}

/**
 * {@link pinCmuxWorkspace}'s body, run only while the supervisor-pin lock is held.
 *
 * @returns the ref pinned, the plan performed and the stale flags it cleared, or the typed refusal
 */
async function pinOwnWorkspaceHeld({
  deps,
  workspaceRef,
}: {
  deps: CmuxWorkspacePinDeps;
  workspaceRef: string | undefined;
}): Promise<Result<CmuxWorkspacePinOutcome, CmuxWorkspacePinError>> {
  const { detection } = deps;
  if (detection.kind !== "active") {
    return err(PinWorkspaceErrors.noSession({ problem: supervisorSessionProblem({ detection }) }));
  }
  const own = await ownWorkspaceId({ deps, workspaceRef });
  if (own.isErr()) {
    return err(own.error);
  }
  const workspaces = await deps.listWorkspaces();
  if (workspaces.isErr()) {
    return err(workspaces.error);
  }
  const listed = listedPinTarget({ targetWorkspaceId: own.value, workspaces: workspaces.value });
  if (listed.isErr()) {
    return err(listed.error);
  }
  const plan = supervisorPinPlan({
    disposition: deps.readDisposition(),
    location: { kind: "cmux", workspaceId: own.value },
    session: detection.session,
  });
  if (plan.isErr()) {
    return err(plan.error);
  }
  const rerecordedFrom = plan.value.kind === "re-record" ? plan.value.from : undefined;
  const gone = reRecordedSessionGone({ deps, rerecordedFrom });
  if (gone.isErr()) {
    return err(gone.error);
  }
  const ref = listed.value.workspaceRef;
  const pinned = await deps.pinWorkspace({ workspaceId: own.value });
  if (pinned.isErr()) {
    return err(pinned.error);
  }
  const recorded = await recordOrRollBack({
    deps,
    detection,
    plan: plan.value,
    ref,
    rerecordedFrom,
    wasPinned: listed.value.pinned,
    workspaceId: own.value,
  });
  if (recorded.isErr()) {
    return err(recorded.error);
  }
  const { cleared, uncleared } = await clearStaleFlags({
    deps,
    targetWorkspaceId: own.value,
    workspaces: workspaces.value,
  });
  return ok({ cleared, plan: plan.value, ref, session: detection.session, uncleared });
}

/**
 * Write the record naming this session in its own workspace, taking down a flag this run set when the write fails.
 *
 * @param plan the pin plan; an `already-recorded` one writes nothing
 * @param ref the workspace's ref, for the record and the refusal
 * @param rerecordedFrom the session a re-record replaces, when the plan is one
 * @param wasPinned whether cmux listed the workspace pinned before this run touched it
 * @returns nothing, or the write refusal carrying what became of the flag
 */
async function recordOrRollBack({
  deps,
  detection,
  plan,
  ref,
  rerecordedFrom,
  wasPinned,
  workspaceId,
}: {
  deps: CmuxWorkspacePinDeps;
  detection: ActiveSupervisorDetection;
  plan: PinPlan;
  ref: string;
  rerecordedFrom: VisibleSupervisorSession | undefined;
  wasPinned: boolean;
  workspaceId: string;
}): Promise<Result<void, PinWorkspaceError>> {
  // A record already naming this session here is left as written: rewriting it would move `pinnedAtIso`, the floor an
  // intake read opens at, and append a chain link for a seat that never moved. Only the flag is restored.
  const recorded: Result<void, string> =
    plan.kind === "already-recorded"
      ? ok(undefined)
      : deps.recordPin({
          detection,
          nowIso: deps.nowIso(),
          rerecordedFrom,
          workspaceId,
          workspaceRef: ref,
        });
  if (recorded.isErr()) {
    return err(
      PinWorkspaceErrors.recordWriteFailed({
        ref,
        rollback: await rollBackFlag({ deps, wasPinned, workspaceId }),
        why: recorded.error,
      }),
    );
  }
  return ok(undefined);
}

/**
 * The caller's own workspace id, refusing a `--workspace` that names any other before anything is written.
 *
 * @param workspaceRef the `--workspace` value, when one was passed
 * @returns the caller's own workspace id, or why it could not be pinned
 */
async function ownWorkspaceId({
  deps,
  workspaceRef,
}: {
  deps: CmuxWorkspacePinDeps;
  workspaceRef: string | undefined;
}): Promise<Result<string, CmuxError | PinWorkspaceError | SessionHarnessError>> {
  const own = await deps.targetWorkspaceId({ workspaceRef: undefined });
  if (own.isErr()) {
    return err(own.error);
  }
  if (workspaceRef !== undefined) {
    const named = await deps.targetWorkspaceId({ workspaceRef });
    if (named.isErr()) {
      return err(named.error);
    }
    if (named.value !== own.value) {
      return err(PinWorkspaceErrors.otherWorkspace({ workspaceRef }));
    }
  }
  return ok(own.value);
}

/**
 * Refuse a re-record while the session it would replace still runs, or cannot be measured; nothing to check when the
 * plan replaces nobody.
 *
 * @param rerecordedFrom the session a re-record would replace, when the plan is one
 * @returns nothing, or the re-record refusal
 */
function reRecordedSessionGone({
  deps,
  rerecordedFrom,
}: {
  deps: CmuxWorkspacePinDeps;
  rerecordedFrom: VisibleSupervisorSession | undefined;
}): Result<void, ReRecordError> {
  if (rerecordedFrom !== undefined) {
    const verdict = reRecordVerdict({
      from: rerecordedFrom,
      liveness: deps.recordedSessionLiveness({ session: rerecordedFrom }),
    });
    if (verdict.isErr()) {
      return err(verdict.error);
    }
  }
  return ok(undefined);
}

/**
 * Take down every stale flag elsewhere — display only, so one that will not come down is a warning, never a failure.
 *
 * @param targetWorkspaceId the workspace just pinned and recorded, whose flag stays
 * @param workspaces every workspace cmux listed before the pin
 * @returns the refs taken down, and those that would not come down with why
 */
async function clearStaleFlags({
  deps,
  targetWorkspaceId,
  workspaces,
}: {
  deps: CmuxWorkspacePinDeps;
  targetWorkspaceId: string;
  workspaces: readonly CmuxWorkspaceSummary[];
}): Promise<{ cleared: readonly string[]; uncleared: readonly UnclearedFlag[] }> {
  const cleared: string[] = [];
  const uncleared: UnclearedFlag[] = [];
  for (const stale of stalePinnedElsewhere({ targetWorkspaceId, workspaces })) {
    const down = await deps.unpinWorkspace({ workspaceId: stale.workspaceId });
    if (down.isErr()) {
      uncleared.push({ ref: stale.workspaceRef, why: down.error.message });
    } else {
      cleared.push(stale.workspaceRef);
    }
  }
  return { cleared, uncleared };
}

/**
 * Take down the flag a failed pin set, before the lock is released — never one that was already up before the run.
 *
 * @param wasPinned whether cmux listed the workspace pinned before this run touched it
 * @returns what became of the flag
 */
async function rollBackFlag({
  deps,
  wasPinned,
  workspaceId,
}: {
  deps: CmuxWorkspacePinDeps;
  wasPinned: boolean;
  workspaceId: string;
}): Promise<"unpinned" | "left-as-found" | { readonly failed: string }> {
  if (wasPinned) {
    return "left-as-found";
  }
  const down = await deps.unpinWorkspace({ workspaceId });
  return down.isErr() ? { failed: down.error.message } : "unpinned";
}
