/**
 * What `handover park` needs from the harness its seat runs on: choose the seat, judge it again right before the
 * journal append, and close it after. `./parkRun.ts` owns the order — judge, journal, print, close — and is the same
 * for both harnesses; cmux answers it over its screen (wired in `./parkDeps.ts`) and `./parkAppSeat.ts` over the desktop app's
 * lifecycle, and `./parkHarnessChoice.ts` decides which one a run's seat is on. No harness ever stands in for the other.
 */
import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import type { ParkedEvent } from "../../../handover/parkedEvent.js";
import type { Result } from "../../../lib/result.js";
import type { AppSessionClaim } from "../../../sessionHarness/appSessionOrigin.js";
import type { ChosenSeat } from "./parkChooseSeat.js";
import type { ParkFailure } from "./parkFailure.js";
import type { ParkPlan } from "./parkRunJournal.js";

/** What the act did, for the lines printed after it. */
export interface Parked {
  readonly event: ParkedEvent;
  readonly forced: boolean;
  readonly residueLines: readonly string[];
}

/**
 * One harness's half of a park. The seat travels as cmux's row shape on both, since the app's sessions convert into it
 * losslessly (`../../../sessionHarness/cmuxSession.ts`) and the parked event's fields are named for it.
 */
export interface ParkSeatHost {
  /**
   * The run's seat among every live session this harness hosts, judged once.
   *
   * @param options the plan, the `--workspace` the caller named, and the park hatch's reader
   * @returns the chosen seat, or why none may be parked
   */
  readonly choose: (options: {
    plan: ParkPlan;
    requested: string | undefined;
    runningSeatHatchOpen: () => boolean;
  }) => Promise<Result<ChosenSeat, ParkFailure>>;
  /**
   * The chosen seat judged again from a fresh read, right before the journal append.
   *
   * @param options the plan, the seat as chosen, and the park hatch's reader
   * @returns the seat with its fresh tail, or why it may no longer be parked
   */
  readonly judge: (options: {
    plan: ParkPlan;
    seat: CmuxWorkspaceSummary;
    runningSeatHatchOpen: () => boolean;
  }) => Promise<Result<ChosenSeat, ParkFailure>>;
  /**
   * Close the seat the journal already names parked — the last act, since a seat parking itself does not outlive it.
   *
   * @param options whether only the hatch let it through, the state home its ledger row is in, and the seat
   * @returns the residue lines to print, or the failure the close met
   */
  readonly close: (options: {
    forced: boolean;
    home: string;
    seat: CmuxWorkspaceSummary;
  }) => Promise<Result<readonly string[], ParkFailure>>;
}

/** A park's choose, journal and close, run against whichever harness was opened. */
export type ParkBody = (options: { host: ParkSeatHost }) => Promise<Result<Parked, ParkFailure>>;

/** Open cmux for the length of a park, its connection opened and closed around `body`. */
export type CmuxParkHostOpener = (options: {
  /** The caller's own `CMUX_WORKSPACE_ID`, when it runs in cmux: how a seat parking itself is told. */
  callerSessionId: string | undefined;
  body: ParkBody;
}) => Promise<Result<Parked, ParkFailure>>;

/**
 * Open the desktop app for the length of a park. The caller's claim is UNVERIFIED here: the opener asks the app to
 * vouch for it before any seat counts as the caller's own, and refuses with nothing written when the app will not.
 */
export type AppParkHostOpener = (options: {
  /** What the caller's environment claims of its own app session, when it claims one. */
  callerClaim: AppSessionClaim | undefined;
  body: ParkBody;
}) => Promise<Result<Parked, ParkFailure>>;
