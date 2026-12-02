/**
 * How every recovery attempt opens, whole-fleet (`./resumeRun.ts`) or one seat (`./resumeSeatRun.ts`): take the fleet
 * lock, read the journal's history, journal the start, then read the plan register — refusing the attempt, journalled,
 * before anything is touched when the register will not read, since relaunching on an unknown set of plans is booting
 * on whatever credential is ambient.
 */
import { randomUUID } from "node:crypto";

import { err, ok, type Result } from "#lib/result.js";

import { ownProcessStart } from "../../../admit/lockHolder.js";
import type { ClaudeAccount } from "../../../claude/contracts.js";
import { crashLoopingSeats } from "../../../fleet/crashLoop.js";
import { acquireFleetLock } from "../../../fleet/locks.js";
import type { FleetPort } from "../../../fleet/port.js";
import type { FleetAccountNames, FleetRefusal } from "../../../fleet/refusals.js";
import type { PlanRegisterPort } from "../../../plans/port.js";
import { type FleetCommandError, FleetCommandErrors } from "./errors.js";
import { accountNames, accountsOf } from "./resumeEvidence.js";
import { type FleetResumeCompletion, finish, nowIso, type PassState, refusePass } from "./resumePassState.js";

/** What one invocation asked for. */
export interface FleetResumeRequest {
  readonly home: string;
  readonly episodeId: string;
  /** The longest one worker relaunch paces on the boots in flight before it goes regardless. */
  readonly bootPaceSeconds: number;
  /** How long the supervisor gets to say it is caught up. */
  readonly reorientSeconds: number;
}

/**
 * Open one attempt: take the lock, read the journal's history, and journal the start.
 *
 * @param request the invocation
 * @param fleet where the journal lives
 * @returns the pass's state and the seats the history says are looping, or why it could not open — the lock not
 *   free, or a journal that would not read or would not take the start
 */
async function openPass({
  fleet,
  request,
}: {
  fleet: FleetPort;
  request: FleetResumeRequest;
}): Promise<Result<{ state: PassState; loops: ReturnType<typeof crashLoopingSeats> }, FleetCommandError>> {
  const locked = acquireFleetLock({ home: request.home, nowIso: nowIso() });
  if (locked.isErr()) {
    return err(FleetCommandErrors.lockUnavailable({ cause: locked.error }));
  }
  const history = await fleet.readResumeJournal({ home: request.home });
  if (history.isErr()) {
    locked.value.release();
    return err(FleetCommandErrors.resumeJournalReadFailed({ cause: history.error }));
  }
  const loops = crashLoopingSeats({ events: history.value.events, nowIso: nowIso() });
  const state: PassState = {
    attemptId: randomUUID(),
    deferred: false,
    fleet,
    home: request.home,
    lines: [],
    passRefusal: undefined,
    refusals: [],
    releaseLock: locked.value.release,
  };
  const pidStart = ownProcessStart();
  // Never best-effort: an attempt the journal does not show is one the page and the app cannot see, so nothing runs.
  const started = await fleet.appendResumeEvent({
    event: {
      atIso: nowIso(),
      attemptId: state.attemptId,
      episodeId: request.episodeId,
      kind: "attempt-started",
      pid: process.pid,
      schemaVersion: 1,
      ...(pidStart === undefined ? {} : { pidStart }),
    },
    home: request.home,
  });
  if (started.isErr()) {
    state.releaseLock();
    return err(FleetCommandErrors.resumeStartJournalFailed({ cause: started.error }));
  }
  return ok({ loops, state });
}

/**
 * The pass refusal for a plan register that would not read, shared by the pass and its preview.
 *
 * @param message why the register would not read
 * @returns the `STORE_REFUSED` refusal
 */
export function unreadableRegisterRefusal({ message }: { message: string }): FleetRefusal {
  return {
    code: "STORE_REFUSED",
    message: `the plan register could not be read, so no seat was touched: ${message}`,
    storeRefusal: "configuration",
  };
}

/** An attempt opened with its plan register read: ready to act on, or already finished on an unreadable register. */
export type RegisteredPass =
  | {
      readonly kind: "open";
      readonly state: PassState;
      readonly loops: ReturnType<typeof crashLoopingSeats>;
      readonly accounts: readonly ClaudeAccount[];
      readonly names: FleetAccountNames;
    }
  | { readonly kind: "refused"; readonly completion: FleetResumeCompletion };

/**
 * Open one attempt and read its plan register. A register that will not read ends the attempt there, journalled as a
 * refusal, before the console, the chair or any worker is touched.
 *
 * @param request the invocation
 * @param fleet where the journal lives
 * @param port where the plan register is read
 * @returns the open pass with its accounts, the finished refusal, or why the attempt could not open at all
 */
export async function openRegisteredPass({
  fleet,
  request,
  port,
}: {
  fleet: FleetPort;
  request: FleetResumeRequest;
  port: PlanRegisterPort;
}): Promise<Result<RegisteredPass, string>> {
  const opened = await openPass({ fleet, request });
  if (opened.isErr()) {
    return err(opened.error.message);
  }
  const { loops, state } = opened.value;
  const read = await accountsOf({ home: request.home, port });
  if (read.isErr()) {
    refusePass({ refusal: unreadableRegisterRefusal({ message: read.error.message }), state });
    const completion = await finish({ accounts: accountNames({ accounts: [], home: request.home }), state });
    return ok({ completion, kind: "refused" });
  }
  const accounts = read.value;
  return ok({ accounts, kind: "open", loops, names: accountNames({ accounts, home: request.home }), state });
}
