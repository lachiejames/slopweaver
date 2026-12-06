/**
 * The Recovery check's state in the running app, and the one pass every surface shares. The menu bar's Recovery item
 * and the Sessions page's Recovery button each call {@link pressFleetRecovery}; the chair-recovery timer
 * (`./chairRecoveryShell.ts`) calls {@link pressAutomaticFleetRecovery} once per outage when it reads the supervisor
 * down, by the owner's ruling that recovery be automatic. Both step the same state synchronously, so a
 * second start from anywhere while a pass runs starts nothing, and an automatic pass shows on the Sessions page and in
 * the menu exactly as a pressed one does. Nothing else starts a pass: not the app's launch, not a calendar. The state
 * lives in memory only, so the app opens on "not run since the app opened".
 *
 * The decisions are `fleetRecoveryCheck.ts`; the process is `fleetProcess.ts`'s `recoverFleet`.
 */
import type { Result } from "neverthrow";

import { type CheckoutError, type FleetRecoveryError, FleetRecoveryErrors } from "./errors";
import { recoverFleet } from "./fleetProcess";
import {
  type FleetRecoveryEvent,
  type FleetRecoveryResult,
  type FleetRecoveryState,
  RECOVERY_IDLE,
  stepFleetRecovery,
} from "./fleetRecoveryCheck";

/** What the Recovery check reads from, and tells, the rest of the shell. */
export interface FleetRecoveryHost {
  /** The checkout whose `bin/slopweaver` runs. */
  readonly checkout: () => Result<string, CheckoutError>;
  /** The state changed: redraw the Sessions page and the menu. */
  readonly changed: () => void;
}

/**
 * How an automatic start ended, for the timer's saved attempt: `already-running` is a pass already under way, the
 * owner's most likely, so this one started nothing and needs none; `unsaved` is an attempt that would not save, so
 * nothing started.
 */
export type AutomaticRecoveryOutcome =
  | { readonly kind: "already-running" }
  | { readonly kind: "unsaved" }
  | { readonly kind: "finished"; readonly result: FleetRecoveryResult }
  | { readonly kind: "no-result"; readonly error: FleetRecoveryError };

let host: FleetRecoveryHost | undefined;
let state: FleetRecoveryState = RECOVERY_IDLE;

/**
 * Apply one event and tell the shell.
 *
 * @param event what happened
 * @returns whether that event starts a pass
 */
function apply({ event }: { event: FleetRecoveryEvent }): boolean {
  const step = stepFleetRecovery({ event, state });
  state = step.state;
  host?.changed();
  return step.run;
}

/**
 * Run the pass the state already reads as running, and apply how it ended.
 *
 * @param checkout the checkout whose `bin/slopweaver` runs
 * @returns the result, or why there is none
 */
async function runPass({ checkout }: { checkout: string }): Promise<Result<FleetRecoveryResult, FleetRecoveryError>> {
  const ran = await recoverFleet({ checkout });
  if (ran.isErr()) {
    apply({ event: { error: ran.error, kind: "no-result" } });
    return ran;
  }
  apply({ event: { kind: "finished", result: ran.value } });
  return ran;
}

/**
 * Where the Recovery check stands now.
 *
 * @returns the state
 */
export function fleetRecoveryState(): FleetRecoveryState {
  return state;
}

/**
 * The owner pressed Recovery, in the menu or on the Sessions page: start one pass unless one is running.
 */
export function pressFleetRecovery(): void {
  if (host === undefined) {
    return;
  }
  const checkout = host.checkout();
  if (!apply({ event: { kind: "pressed" } })) {
    return;
  }
  if (checkout.isErr()) {
    apply({ event: { error: FleetRecoveryErrors.didNotRun({ detail: checkout.error.message }), kind: "no-result" } });
    return;
  }
  void runPass({ checkout: checkout.value });
}

/**
 * The app read the supervisor down: start one pass unless one is running, but only once `reserve` has put the
 * timer's attempt on disk. The state reads running BEFORE that write, so no press can start a second pass during it.
 *
 * @param reserve save the timer's attempt for this outage; false, or a throw, when it did not save
 * @returns how the start ended
 */
export async function pressAutomaticFleetRecovery({
  reserve,
}: {
  reserve: () => Promise<boolean>;
}): Promise<AutomaticRecoveryOutcome> {
  if (host === undefined) {
    return {
      error: FleetRecoveryErrors.didNotRun({ detail: "the Recovery check has not started" }),
      kind: "no-result",
    };
  }
  const checkout = host.checkout();
  if (!apply({ event: { kind: "pressed" } })) {
    return { kind: "already-running" };
  }
  // A reservation that throws is one that did not save: the state must leave running either way, or no press and
  // no later outage could ever start a pass again.
  const reserved = await reserve().catch(() => false);
  if (!reserved) {
    apply({ event: { error: FleetRecoveryErrors.notReserved(), kind: "no-result" } });
    return { kind: "unsaved" };
  }
  if (checkout.isErr()) {
    const error = FleetRecoveryErrors.didNotRun({ detail: checkout.error.message });
    apply({ event: { error, kind: "no-result" } });
    return { error, kind: "no-result" };
  }
  const ran = await runPass({ checkout: checkout.value });
  if (ran.isErr()) {
    return { error: ran.error, kind: "no-result" };
  }
  return { kind: "finished", result: ran.value };
}

/**
 * Give the Recovery check its host. Starts nothing: a pass runs on a press or the chair-recovery timer's start.
 *
 * @param recoveryHost what the check reads from the rest of the shell
 */
export function startFleetRecoveryShell({ recoveryHost }: { recoveryHost: FleetRecoveryHost }): void {
  host = recoveryHost;
}
