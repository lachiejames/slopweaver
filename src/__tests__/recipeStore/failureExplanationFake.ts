/**
 * The failure explanations register over an in-memory ledger, for unit tests: the REAL port and ledger orchestration
 * with the real retired-file listing, the database alone swapped (`../ledgerFake.ts`).
 */
import type { RecipeError } from "../../live/automation/errors.js";
import {
  type FailureExplanationPort,
  failureExplanationDomainSeams,
  failureExplanationPortOver,
} from "../../live/automation/failureExplanationPort.js";
import { type InMemoryLedger, inMemoryLedger } from "../ledgerFake.js";

/** A fixed clock, so a stamped line reads the same on every run. */
const FIXED_NOW = (): Date => new Date("2026-09-08T12:00:00.000Z");

/**
 * The in-memory ledger the port runs over, for a test that asserts on its store or makes it refuse.
 *
 * @returns the ledger
 */
export function memoryFailureExplanationLedger(): InMemoryLedger<RecipeError> {
  return inMemoryLedger({ ...failureExplanationDomainSeams(), now: FIXED_NOW, seed: [] });
}

/**
 * The port over an in-memory ledger.
 *
 * @param ledger the ledger to run over, when a test keeps a handle on it; a fresh one otherwise
 * @returns the port
 */
export function memoryFailureExplanationPort({
  ledger = memoryFailureExplanationLedger(),
}: {
  ledger?: InMemoryLedger<RecipeError>;
} = {}): FailureExplanationPort {
  return failureExplanationPortOver({ ledger });
}
