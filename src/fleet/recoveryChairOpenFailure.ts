/**
 * Why a supervisor chair did not open, one code per cause, so a Recovery pass branches on what the cause PROVES
 * rather than on whether a slug happens to be present (`recoveryRestart.ts`).
 *
 * Two causes fail before the spawn runs and carry no slug: no main checkout, and a successor doc that could not be
 * written. Three follow a spawn that left no open app row in the ledger, and carry the doc's slug: a spawn the
 * backoff deferred (exit 4), a spawn that exited non-zero for any other reason, and a spawn that exited 0. The ledger
 * append is best-effort, so all three have the app asked before they count as refused. Recovery spawns past the
 * backoff, so no recovery spawn exits 4 today; the deferred code names that cause where a caller can still meet it.
 */
import type { FleetError } from "./errors.js";
import { boundedReason } from "./recoveryCheck.js";

/** No main checkout to seat the chair in; nothing was spawned. */
export interface RecoveryMainCheckoutUnavailableFailure {
  readonly code: "MAIN_CHECKOUT_UNAVAILABLE";
  readonly message: string;
}

/** The successor doc could not be written; nothing was spawned. */
export interface RecoverySuccessorDocWriteFailedFailure {
  readonly code: "SUCCESSOR_DOC_WRITE_FAILED";
  readonly message: string;
}

/** The spawn backoff deferred it, exit 4, before it launched anything, and the ledger names no chair. */
export interface RecoverySpawnDeferredFailure {
  readonly code: "SPAWN_DEFERRED";
  readonly message: string;
  readonly slug: string;
}

/** The spawn exited non-zero, not deferred, and the ledger names no chair — one may still be running. */
export interface RecoverySpawnExitedNonzeroFailure {
  readonly code: "SPAWN_EXITED_NONZERO";
  readonly message: string;
  readonly exitCode: number;
  readonly slug: string;
}

/** The spawn exited 0 and the ledger names no chair — one may still be running. */
export interface RecoverySpawnExitedZeroUnrecordedFailure {
  readonly code: "SPAWN_EXITED_ZERO_UNRECORDED";
  readonly message: string;
  readonly slug: string;
}

/** A chair that did not open, by cause. */
export type RecoveryChairOpenFailure =
  | RecoveryMainCheckoutUnavailableFailure
  | RecoverySuccessorDocWriteFailedFailure
  | RecoverySpawnDeferredFailure
  | RecoverySpawnExitedNonzeroFailure
  | RecoverySpawnExitedZeroUnrecordedFailure;

/** The one way each cause is built. */
export const RecoveryChairOpenFailures = {
  mainCheckoutUnavailable: ({ reasons }: { reasons: readonly string[] }): RecoveryMainCheckoutUnavailableFailure => ({
    code: "MAIN_CHECKOUT_UNAVAILABLE",
    message: boundedReason({ text: `no main checkout to seat the chair in: ${reasons.join("; ")}` }),
  }),
  spawnDeferred: ({ reason, slug }: { reason: string; slug: string }): RecoverySpawnDeferredFailure => ({
    code: "SPAWN_DEFERRED",
    message: boundedReason({ text: reason }),
    slug,
  }),
  spawnExitedNonzero: ({
    exitCode,
    reason,
    slug,
  }: {
    exitCode: number;
    reason: string;
    slug: string;
  }): RecoverySpawnExitedNonzeroFailure => ({
    code: "SPAWN_EXITED_NONZERO",
    exitCode,
    message: boundedReason({ text: reason }),
    slug,
  }),
  spawnExitedZeroUnrecorded: ({ slug }: { slug: string }): RecoverySpawnExitedZeroUnrecordedFailure => ({
    code: "SPAWN_EXITED_ZERO_UNRECORDED",
    message: `the spawn exited 0 and the ledger names no open app session for ${slug}`,
    slug,
  }),
  successorDocWriteFailed: ({ cause }: { cause: FleetError }): RecoverySuccessorDocWriteFailedFailure => ({
    code: "SUCCESSOR_DOC_WRITE_FAILED",
    message: boundedReason({ text: cause.message }),
  }),
} as const;
