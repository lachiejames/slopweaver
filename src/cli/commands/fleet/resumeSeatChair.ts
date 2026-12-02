/**
 * The chair's half of `slopweaver fleet resume supervisor` (`./resumeSeatRun.ts`): the one-seat pass that reaches
 * the chair alone — relaunch it when walled, resume it on its pin when cold, nudge it and wait for its caught-up line,
 * as the whole pass does after its workers — or, for an app chair, its app seat.
 *
 * The seat is keyed by the session the preview read on the chair, so a pin that names another session under the lock
 * is refused `HELD`, never followed to the new chair.
 */
import type { Result } from "#lib/result.js";

import type { ClaudeAccount } from "../../../claude/contracts.js";
import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { planAppResume } from "../../../fleet/appResumePlan.js";
import type { FleetCrashLoop } from "../../../fleet/crashLoop.js";
import type { FleetRefusal } from "../../../fleet/refusals.js";
import type { CmuxHostReach, CmuxHostSurface } from "../../../sessionHarness/cmuxHost.js";
import type { SessionItem } from "../../../sessions/session.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import type { ReseatDeps } from "../cmux/reseatPass.js";
import { type AppResumeDeps, resumeAppSeat } from "./resumeApp.js";
import { awaitChairReorientation, chairWorkspaceOf, cmuxPinVerdict, resumeChair } from "./resumeChair.js";
import type { FleetResumeRequest } from "./resumeOpen.js";
import { type PassState, refusePass } from "./resumePassState.js";
import { readWalls } from "./resumeSeat.js";

/** Everything one narrowed pass reaches, once the attempt is open and the register read. */
export interface SeatPass {
  readonly request: FleetResumeRequest;
  readonly client: CmuxHostSurface & CmuxHostReach;
  /** The reseat deps this pass acts through, filling `signedOut` with each workspace the sign-in guard refused. */
  readonly reseat: (options: { readonly signedOut: Map<string, string> }) => ReseatDeps;
  readonly app: AppResumeDeps;
  readonly state: PassState;
  readonly loops: ReadonlyMap<string, FleetCrashLoop>;
  readonly accounts: readonly ClaudeAccount[];
  readonly disposition: SupervisorPinDisposition;
  readonly workspaces: readonly CmuxWorkspaceSummary[];
  readonly rows: readonly SessionItem[];
  readonly ledger: Result<readonly SessionItem[]>;
}

/**
 * The `HELD` refusal a narrowed pass ends on when the seat it was named is no longer there under its lock.
 *
 * @param label the seat as the pass names it
 * @param why what changed since the preview, finishing "but …"
 * @returns the refusal, saying nothing was resumed in its place
 */
export function seatGoneRefusal({ label, why }: { label: string; why: string }): FleetRefusal {
  return {
    code: "HELD",
    message: `${label} was chosen for a one-seat resume, but ${why} — nothing was resumed in its place`,
  };
}

/** The refusal for a chair that now holds another session than the one previewed, or `undefined` when it is the same. */
function chairMovedRefusal({ previewed, held }: { previewed: string; held: string }): FleetRefusal | undefined {
  if (previewed === held) {
    return undefined;
  }
  return seatGoneRefusal({
    label: "supervisor",
    why: `the supervisor is now session ${held}, not session ${previewed} the preview read`,
  });
}

/** The app chair alone, when it is still the session the preview read. */
async function resumeAppChairSeat({ pass, sessionId }: { pass: SeatPass; sessionId: string }): Promise<void> {
  const { state } = pass;
  const plan = planAppResume({ docOf: pass.app.docOf, ledger: pass.ledger, pin: pass.disposition });
  if (plan.kind === "unreadable") {
    refusePass({ refusal: plan.refusal, state });
    return;
  }
  if (plan.chair.kind === "unmatched") {
    refusePass({ refusal: plan.chair.refusal, state });
    return;
  }
  if (plan.chair.kind !== "target") {
    const why = "the pin names no app chair this pass can resume";
    refusePass({ refusal: seatGoneRefusal({ label: "supervisor", why }), state });
    return;
  }
  const moved = chairMovedRefusal({ held: plan.chair.target.sessionId, previewed: sessionId });
  if (moved !== undefined) {
    refusePass({ refusal: moved, state });
    return;
  }
  await resumeAppSeat({ deps: pass.app, state, target: plan.chair.target });
}

/**
 * The chair alone, and only the chair the preview read: its app seat through the app, or its cmux tab through the
 * chair's whole half. A pin that now names another session is refused, never followed.
 *
 * @param pass the open pass and everything it read under the lock
 * @param sessionId the chair's session as the preview read it
 */
export async function resumeSupervisorSeat({ pass, sessionId }: { pass: SeatPass; sessionId: string }): Promise<void> {
  const { state } = pass;
  const verdict = cmuxPinVerdict({ disposition: pass.disposition });
  if (verdict.kind === "refused") {
    refusePass({ refusal: verdict.refusal, state });
    return;
  }
  const pin = verdict.pin;
  if (pin === undefined) {
    await resumeAppChairSeat({ pass, sessionId });
    return;
  }
  const moved = chairMovedRefusal({ held: pin.session.id, previewed: sessionId });
  if (moved !== undefined) {
    refusePass({ refusal: moved, state });
    return;
  }
  const signedOut = new Map<string, string>();
  const deps = pass.reseat({ signedOut });
  const chair = chairWorkspaceOf({ pin, workspaces: pass.workspaces });
  const walls = await readWalls({ deps, workspaces: chair === undefined ? [] : [chair] });
  const half = await resumeChair({
    accounts: pass.accounts,
    client: pass.client,
    deps,
    loops: pass.loops,
    pin,
    signedOut,
    state,
    walls,
    workspaces: pass.workspaces,
  });
  if (half.standing === undefined || half.workspace === undefined) {
    return;
  }
  await awaitChairReorientation({
    chair: half.workspace,
    client: pass.client,
    reorientSeconds: pass.request.reorientSeconds,
    standing: half.standing,
    state,
  });
}
