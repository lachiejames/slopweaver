/**
 * Shared fixtures for the `console-sync-failed` monitor's tests: the store's ledger and the fallback file as their
 * readers return them, read whole, so a case states only its rows.
 */
import { ok, type Result } from "../../../lib/result.js";
import type { ConsoleSyncFailureStoreError } from "../../../live/consoleSyncFailureErrors.js";
import type {
  ConsoleSyncAppendFailure,
  ConsoleSyncAppendFailureLedger,
  ConsoleSyncFailure,
  ConsoleSyncLedger,
} from "../../../live/consoleSyncFailureStore.js";

/** The instant every case is judged at. */
export const NOW = "2026-11-12T10:00:00.000Z";

/** Where the fallback file is said to be read from. */
export const FALLBACK_PATH = "/fallback";

/**
 * The store's ledger read whole: these rows, in this `seq` order, and no damage.
 *
 * @returns the ledger as the reader would return it
 */
export function rowsOf(
  ...failures: readonly ConsoleSyncFailure[]
): Result<ConsoleSyncLedger, ConsoleSyncFailureStoreError> {
  return ok({ damaged: 0, failures });
}

/**
 * The fallback file read whole: these refused rows, in file order, and no damage.
 *
 * @returns the fallback as the reader would return it
 */
export function refusedOf(...failures: readonly ConsoleSyncAppendFailure[]): Result<ConsoleSyncAppendFailureLedger> {
  return ok({ damaged: 0, failures, path: FALLBACK_PATH });
}

/** A fallback holding nothing: the store refused no row. */
export const NO_REFUSALS = refusedOf();
