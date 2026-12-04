/**
 * What one pass of `slopweaver fleet recover` does to the world, as the contract `recoveryPass.ts` is driven through:
 * the desktop app (`recoveryHost.ts`), the supervisor chair, the scratch directories (`recoveryScratch.ts`), routing,
 * the clock and the Recovery lock. Types only, so a test hands a pass plain functions and the CLI hands it the real ones.
 */
import type { Result } from "#lib/result.js";

import type { AppSessionSnapshot } from "../sessionHarness/appProtocol.js";
import type { AppChairPinLook } from "../supervisor/appPinCmuxGate.js";
import type { FleetChairRetireFailedError, FleetError } from "./errors.js";
import type { RecoveryChairReading, RecoveryChairRunLook, RecoveryPinLook } from "./recoveryChair.js";
import type { RecoveryChairOpenFailure } from "./recoveryChairOpenFailure.js";
import type { RecoveryCandidate, RecoveryEvidence, RecoveryVendor } from "./recoveryCheck.js";
import type { RecoveryPredecessor } from "./recoverySuccessor.js";

/** A throwaway session as this pass addresses it. */
export interface RecoverySession {
  readonly sessionId: string;
  readonly handle: string;
}

/** A launch that did not finish, and the session it left standing when it named one. */
export interface RecoveryOpenFailure {
  readonly message: string;
  readonly left?: RecoverySession;
  /** The app never answered the launch, so its card may still open after this failure. */
  readonly unanswered?: true;
}

/** The desktop app, as far as a pass needs it. */
export interface RecoveryHost {
  /**
   * Open one throwaway session and send it its one message.
   *
   * @param options the plan, the directory it runs in, its ledger key, the message and when it was decided
   * @returns the session, or why it did not open and what it left
   */
  readonly open: (options: {
    candidate: RecoveryCandidate;
    directory: string;
    ledgerKey: string;
    prompt: string;
    openedAtIso: string;
  }) => Promise<Result<RecoverySession, RecoveryOpenFailure>>;
  /**
   * Every session the app knows, ended ones included.
   *
   * @returns the snapshots, or why the app could not be asked
   */
  readonly list: () => Promise<Result<readonly AppSessionSnapshot[], string>>;
  /**
   * End one session and its ledger row.
   *
   * @param options the session
   * @returns nothing once it is proven gone, or why that is not known
   */
  readonly close: (options: { session: RecoverySession }) => Promise<Result<void, string>>;
  /**
   * The throwaway sessions the ledger still holds open.
   *
   * @returns the sessions, or why the ledger could not be read
   */
  readonly leftOpen: () => Result<readonly RecoverySession[], string>;
}

/** The directories throwaway sessions run in. */
export interface RecoveryScratch {
  /**
   * Make one attempt's directory.
   *
   * @param options the attempt
   * @returns the directory, or the failure
   */
  readonly make: (options: { attemptId: string }) => Result<string, FleetError>;
  /**
   * Remove every attempt's directory.
   *
   * @returns nothing, or the failure
   */
  readonly clear: () => Result<void, FleetError>;
  /**
   * Whether a directory is one of this home's.
   *
   * @param options the directory
   * @returns true inside this home's scratch
   */
  readonly holds: (options: { directory: string }) => boolean;
}

/** The supervisor chair, as far as a pass needs it. */
export interface RecoveryChairDeps {
  /**
   * What the supervisor is doing now: running, already starting, down, or not known.
   *
   * @returns the reading, decided before any card opens
   */
  readonly read: () => Promise<RecoveryChairReading>;
  /**
   * Write a successor doc and seat a supervisor from it on one plan, in a visible app card.
   *
   * @param options the plan that passed the check, and the chair it replaces
   * @returns the doc's slug and the app's id for the new chair, or why it did not open
   */
  readonly open: (options: {
    candidate: RecoveryCandidate;
    predecessor: RecoveryPredecessor | undefined;
  }) => Promise<Result<{ readonly slug: string; readonly sessionId: string }, RecoveryChairOpenFailure>>;
  /**
   * The supervisor pin as it reads now.
   *
   * @returns who holds it, or why it could not be read
   */
  readonly pin: () => RecoveryPinLook;
  /**
   * The successor doc's run as it reads now, so a chair that asked the owner or ended its run is seen beside the pin.
   *
   * @param options the successor doc
   * @returns its run, or why it could not be read
   */
  readonly run: (options: { slug: string }) => RecoveryChairRunLook;
  /**
   * Close the board row of a doc whose chair never took the pin.
   *
   * @param options the doc, and why its chair did not take the pin
   * @returns nothing, or why the row could not be closed
   */
  readonly retire: (options: { slug: string; why: string }) => Result<void, FleetChairRetireFailedError>;
  /**
   * The app pin's own gate over cmux read as an app chair's `cmux pin` will read it — with no capability token —
   * asked before any app chair opens, so the press never opens one the pin would refuse
   * (`../supervisor/appPinCmuxGate.ts`).
   *
   * @returns whether an app chair could go on to take the pin, and why not, beside the pin record judged with it
   */
  readonly appPinGate: () => Promise<AppChairPinLook>;
}

/** Everything a pass does to the world. */
export interface RecoveryPassDeps {
  readonly host: RecoveryHost;
  readonly chair: RecoveryChairDeps;
  readonly scratch: RecoveryScratch;
  /**
   * What routing says about one vendor's plans, read as its turn comes.
   *
   * @param options the vendor
   * @returns the plans to try and the ones passed over
   */
  readonly evidence: (options: { vendor: RecoveryVendor }) => Promise<RecoveryEvidence>;
  /**
   * The clock.
   *
   * @returns epoch milliseconds
   */
  readonly nowMs: () => number;
  /**
   * Wait a moment between two looks at a session.
   *
   * @returns once the moment is over
   */
  readonly pause: () => Promise<void>;
  readonly randomBytes: (size: number) => Buffer;
  /**
   * Whether this pass still holds the Recovery lock.
   *
   * @returns false once another took it
   */
  readonly lockHeld: () => boolean;
}
