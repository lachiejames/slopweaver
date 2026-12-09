/**
 * The switch journal over an in-memory ledger, for unit tests: the REAL port and ledger orchestration with the real
 * retired-file listing, the database alone swapped (`../ledgerFake.ts`).
 */
import type { SwitchStoreError } from "../../live/automation/rowSwitch.js";
import { type RowSwitchPort, rowSwitchDomainSeams, rowSwitchPortOver } from "../../live/automation/rowSwitchPort.js";
import { type InMemoryLedger, inMemoryLedger } from "../ledgerFake.js";

/** A fixed clock, so a stamped line reads the same on every run. */
const FIXED_NOW = (): Date => new Date("2026-09-08T12:00:00.000Z");

/**
 * The in-memory ledger the port runs over, for a test that reads back what was journalled or makes it refuse.
 *
 * @returns the ledger
 */
export function memoryRowSwitchLedger(): InMemoryLedger<SwitchStoreError> {
  return inMemoryLedger({ ...rowSwitchDomainSeams(), now: FIXED_NOW, seed: [] });
}

/**
 * The port over an in-memory ledger.
 *
 * @param ledger the ledger to run over, when a test keeps a handle on it; a fresh one otherwise
 * @returns the port
 */
export function memoryRowSwitchPort({
  ledger = memoryRowSwitchLedger(),
}: {
  ledger?: InMemoryLedger<SwitchStoreError>;
} = {}): RowSwitchPort {
  return rowSwitchPortOver({ ledger });
}
