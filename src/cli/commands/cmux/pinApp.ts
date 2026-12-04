/**
 * `cmux pin` run from inside a session the desktop app hosts: record THIS session as the supervisor.
 *
 * Record-only. Nothing is read from cmux, pinned in cmux, launched, renamed or closed: the supervisor is the session
 * the pin record names (`../../../supervisor/authority.ts`), so a cmux flag — restored by a relaunch, or set by hand —
 * is never asked and never blocks. The app must first vouch that the app session id in this process's environment is
 * this process's own (`verifyAppSessionOrigin`); then the strict record decides (`../../../supervisor/pinPlan.ts`),
 * and the record is written and the chain extended, exactly as a cmux pin writes its own.
 *
 * A record naming a different session at this same app session is a RE-RECORD (`../../../supervisor/reRecord.ts`):
 * written only once the recorded session is measured gone.
 *
 * All of it runs under the supervisor-pin lock (`../../../supervisor/pinLock.ts`), taken before the app is asked and
 * released on every path, so a cmux pin or a takeover cannot pass its own checks between this one's read and write.
 *
 * Every effect is a seam, so a test drives the whole path with plain fakes and no socket.
 */
import { err, ok, type Result } from "#lib/result.js";
import { type AppSessionClaim, verifyAppSessionOrigin } from "../../../sessionHarness/appSessionOrigin.js";
import type { AppTransport } from "../../../sessionHarness/appSocketTransport.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { appPinLabel } from "../../../supervisor/appPin.js";
import type { HoldSupervisorPinLock } from "../../../supervisor/pinLock.js";
import { type PinPlan, supervisorPinPlan } from "../../../supervisor/pinPlan.js";
import { type RecordedSessionLiveness, reRecordVerdict } from "../../../supervisor/reRecord.js";
import type { VisibleSupervisorSession } from "../../../supervisor/session.js";

/** The effects an app pin takes, each injected. None of them reaches cmux. */
export interface AppPinDeps {
  /** Takes the supervisor-pin lock, before anything else. */
  readonly holdPinLock: HoldSupervisorPinLock;
  /** The request channel to the app's control plane. */
  readonly transport: AppTransport;
  /** The pin record, read strictly. */
  readonly readDisposition: () => SupervisorPinDisposition;
  /** Whether the session a re-record would replace still runs anywhere but this caller's own process tree. */
  readonly recordedSessionLiveness: (options: { session: VisibleSupervisorSession }) => RecordedSessionLiveness;
  /** Writes the app pin record and extends the chain, or says why the record would not write. */
  readonly record: (options: {
    appSessionId: string;
    session: VisibleSupervisorSession;
    nowIso: string;
    rerecordedFrom: VisibleSupervisorSession | undefined;
  }) => Result<void, string>;
  readonly nowIso: () => string;
}

/** What an app pin came to. */
export interface AppPinOutcome {
  readonly label: string;
  readonly plan: PinPlan;
  /** Whether the record was written this run; false for an idempotent re-pin. */
  readonly wrote: boolean;
}

/**
 * Record the caller's own app session as the supervisor, refusing anything the record refuses.
 *
 * A held supervisor-pin lock refuses before any of it.
 *
 * @param claim the app session this process claims, read from its environment
 * @param deps the injected effects
 * @returns the label and what was done, or the one line saying why nothing was
 */
export async function pinAppSession({
  claim,
  deps,
}: {
  claim: AppSessionClaim;
  deps: AppPinDeps;
}): Promise<Result<AppPinOutcome, { readonly message: string }>> {
  const lock = deps.holdPinLock();
  if (lock.isErr()) {
    return err({ message: lock.error.message });
  }
  try {
    return await pinAppSessionHeld({ claim, deps });
  } finally {
    lock.value.release();
  }
}

/**
 * {@link pinAppSession}'s body, run only while the supervisor-pin lock is held.
 *
 * @returns the label and what was done, or the one line saying why nothing was
 */
async function pinAppSessionHeld({
  claim,
  deps,
}: {
  claim: AppSessionClaim;
  deps: AppPinDeps;
}): Promise<Result<AppPinOutcome, { readonly message: string }>> {
  const vouched = await verifyAppSessionOrigin({ claim, transport: deps.transport });
  if (vouched.isErr()) {
    return err({ message: `the desktop app did not vouch for this session: ${vouched.error.message}` });
  }
  const plan = supervisorPinPlan({
    disposition: deps.readDisposition(),
    location: { appSessionId: claim.appSessionId, kind: "app" },
    session: claim.session,
  });
  if (plan.isErr()) {
    return err({ message: plan.error.message });
  }
  const label = appPinLabel({ appSessionId: claim.appSessionId });
  if (plan.value.kind === "already-recorded") {
    return ok({ label, plan: plan.value, wrote: false });
  }
  let rerecordedFrom: VisibleSupervisorSession | undefined;
  if (plan.value.kind === "re-record") {
    const from = plan.value.from;
    const verdict = reRecordVerdict({ from, liveness: deps.recordedSessionLiveness({ session: from }) });
    if (verdict.isErr()) {
      return err({ message: verdict.error.message });
    }
    rerecordedFrom = from;
  }
  const wrote = deps.record({
    appSessionId: claim.appSessionId,
    nowIso: deps.nowIso(),
    rerecordedFrom,
    session: claim.session,
  });
  if (wrote.isErr()) {
    return err({ message: `the supervisor pin record for ${label} would not write: ${wrote.error}` });
  }
  return ok({ label, plan: plan.value, wrote: true });
}
