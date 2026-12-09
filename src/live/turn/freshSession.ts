/**
 * Wiring the `fresh-visible-session` tier's abstract launch seam (`tier.ts`'s `TierDeps.launchVisibleSession`)
 * to the REAL launch primitive — the session harness's launcher (`../../sessionHarness/launch.ts`), the same one
 * every handover spawn opens through, on whichever harness the dispatch names. No second spawning primitive.
 *
 * Deciding the actual `VisibleSessionPlan` for one Slack ask — which checkout, which pickup text — is the
 * caller's (`askSessionPlan.ts`, `cmux/plan.ts`'s review plan). What this module proves is narrower: given an
 * already-decided plan, the harness's own launcher opens a real, verified session and reports back through
 * `tier.ts`'s host-neutral contract.
 *
 * ## The durable record is written between the prepare and the delivery, by the launcher itself
 *
 * A fast fresh agent that could read its pickup and act before its own dispatch record exists is a real race.
 * The launcher hands its initial-message resolver the address the session was PREPARED at — booted on cmux,
 * created and unsent on the app — and {@link launchFreshVisibleSession} runs the caller's `beforeDelivery` there,
 * so the record exists before a single character reaches the session. A `beforeDelivery` that fails sends
 * nothing: the resolver answers `err`, and the app aborts the prepared session where cmux leaves its booted
 * workspace standing.
 *
 * The witness lane still boots and delivers over cmux in two calls of its own ({@link bootCmuxWorkspaceSession},
 * {@link deliverCmuxWorkspacePickup}); it has no record to write between them that the launcher's resolver could
 * carry, and moving it is a separate change.
 */

import { deliverPickupCommand } from "../../cmux/pickupDelivery.js";
import type { VisibleSessionPlan } from "../../cmux/plan.js";
import { bootCmuxWorkspace, type PickupDelivery, type SpawnDeps, type SpawnFailureDetail } from "../../cmux/spawn.js";
import { err, ok, type Result } from "../../lib/result.js";
import { launchSpecFromPlan } from "../../sessionHarness/cmuxLaunch.js";
import type { SessionLaunchFailedError } from "../../sessionHarness/errors.js";
import type { HarnessName } from "../../sessionHarness/harnessName.js";
import type { HarnessPreparedAddress, SessionLauncher } from "../../sessionHarness/launch.js";
import type { CmuxWorkspaceLaunchOutcome, CmuxWorkspaceSessionRef, FreshVisibleSessionRef } from "./tier.js";

/**
 * The recorded locator of a session the harness prepared at `address`, from the plan it was opened from.
 *
 * @param harness the harness that opened it
 * @param address where the harness says the session stands
 * @param plan the plan it was opened from, for its host, directory and registered name
 * @returns the host-neutral locator
 */
export function freshSessionRefOf({
  harness,
  address,
  plan,
}: {
  harness: HarnessName;
  address: HarnessPreparedAddress;
  plan: Pick<VisibleSessionPlan, "cwd" | "host" | "sessionName">;
}): FreshVisibleSessionRef {
  return {
    cwd: plan.cwd,
    endpointHandle: address.endpointHandle,
    endpointId: address.endpointId,
    handle: address.handle,
    harness,
    host: plan.host,
    sessionId: address.sessionId,
    sessionName: plan.sessionName,
  };
}

/**
 * The key a turn-lane session's ledger row is filed under: the name `claude --name` registered it under, so a
 * ledger row and a `ListAgents` row name the same session; the workspace name for a plan that carries none.
 *
 * @param plan the plan the session is opened from
 * @returns the ledger key
 */
function turnSessionLedgerKey({ plan }: { plan: Pick<VisibleSessionPlan, "sessionName" | "workspaceName"> }): string {
  if (plan.sessionName === undefined) {
    return plan.workspaceName;
  }
  return plan.sessionName;
}

/** A fresh session the launcher opened and delivered its pickup into. */
export interface FreshSessionLaunched {
  readonly session: FreshVisibleSessionRef;
  readonly delivery: PickupDelivery;
}

/**
 * A launch that failed, with how far it got: the session it had prepared when it got that far, and whether the
 * caller's `beforeDelivery` ran to completion there — so the caller can tell a launch that never wrote its record
 * from one whose record must now be corrected.
 */
export interface FreshSessionLaunchFailure {
  readonly failure: SessionLaunchFailedError;
  readonly prepared: FreshVisibleSessionRef | undefined;
  readonly recorded: boolean;
}

/**
 * Open a fresh visible session from an already-decided plan through the harness's launcher, write the caller's
 * durable record at the prepared address, then deliver the plan's pickup — in that order, on either harness.
 *
 * @param harness the harness the launcher opens on, recorded on the locator
 * @param launcher the launcher — a recording one over the harness's deps for real, a plain fake in every test
 * @param plan which checkout, host, model and pickup line to open with
 * @param beforeDelivery the durable write the session must not be able to outrun; an `err` delivers nothing
 * @returns the session and how its pickup's delivery ended, or the failure and how far the launch got
 */
export async function launchFreshVisibleSession({
  harness,
  launcher,
  plan,
  beforeDelivery,
}: {
  harness: HarnessName;
  launcher: SessionLauncher;
  plan: VisibleSessionPlan;
  beforeDelivery: (options: { readonly session: FreshVisibleSessionRef }) => Promise<Result<void, string>>;
}): Promise<Result<FreshSessionLaunched, FreshSessionLaunchFailure>> {
  const progress: { prepared: FreshVisibleSessionRef | undefined; recorded: boolean } = {
    prepared: undefined,
    recorded: false,
  };
  const launched = await launcher.open({
    // Async because the record it writes is a store row: the launcher awaits it before a single character of the
    // pickup is sent.
    resolveInitialMessage: async ({ address }) => {
      const session = freshSessionRefOf({ address, harness, plan });
      progress.prepared = session;
      const written = await beforeDelivery({ session });
      if (written.isErr()) {
        return err(written.error);
      }
      progress.recorded = true;
      return ok({ operation: "open", text: plan.pickupCommand });
    },
    spec: launchSpecFromPlan({ ledgerKey: turnSessionLedgerKey({ plan }), plan }),
  });
  if (launched.isErr()) {
    return err({ failure: launched.error, prepared: progress.prepared, recorded: progress.recorded });
  }
  return ok({
    delivery: launched.value.delivery,
    session: freshSessionRefOf({ address: launched.value, harness, plan }),
  });
}

/**
 * Boot a cmux workspace from an already-decided plan — the boot half only, for the witness lane. No pickup
 * command is sent; {@link deliverCmuxWorkspacePickup} sends it once the caller has recorded the session.
 *
 * @param plan which worktree/workspace to open
 * @param deps the spawn effects — a plain fake in every test, `productionSpawnDeps()` from `sessionHarness/recordedSpawn.js` for real
 * @returns the opened workspace's locator, or why it could not be booted
 */
export async function bootCmuxWorkspaceSession({
  plan,
  deps,
}: {
  plan: VisibleSessionPlan;
  deps: SpawnDeps;
}): Promise<CmuxWorkspaceLaunchOutcome> {
  const outcome = await bootCmuxWorkspace({ deps, plan });
  if (outcome.isErr()) {
    return { reason: outcome.error.reason };
  }
  const opened = outcome.value;
  return {
    session: {
      cwd: plan.cwd,
      host: plan.host,
      sessionName: plan.sessionName,
      surfaceId: opened.surfaceId,
      surfaceRef: opened.surfaceRef,
      workspaceId: opened.workspaceId,
      workspaceRef: opened.workspaceRef,
    },
  };
}

/**
 * Deliver an already-booted cmux workspace's pickup command and report how far its arrival could be confirmed —
 * the witness lane's second half, called only once it has recorded the session {@link bootCmuxWorkspaceSession}
 * opened.
 *
 * The `unwitnessed` arm is passed straight through rather than collapsed into the error: the two carry
 * opposite instructions for the caller, and collapsing them is what recorded a live worker `dispatch-failed`
 * (`../ask/lifecycle.ts`'s `DispatchUnwitnessedEvent`).
 *
 * @param plan the plan naming the pickup text to send
 * @param deps the spawn effects
 * @param session the already-booted workspace to send into
 * @returns how delivery ended — witnessed, or `unwitnessed`, which is NOT a failure — or the reason the line
 *   could not be SENT at all, or is still TYPED in the composer after its Enter budget (a seat running nothing)
 */
export async function deliverCmuxWorkspacePickup({
  plan,
  deps,
  session,
}: {
  plan: VisibleSessionPlan;
  deps: SpawnDeps;
  session: CmuxWorkspaceSessionRef;
}): Promise<Result<PickupDelivery, SpawnFailureDetail>> {
  const outcome = await deliverPickupCommand({
    deps,
    plan,
    workspace: {
      surfaceId: session.surfaceId,
      surfaceRef: session.surfaceRef,
      workspaceId: session.workspaceId,
      workspaceRef: session.workspaceRef,
    },
  });
  return outcome.map(({ delivery }) => delivery);
}
