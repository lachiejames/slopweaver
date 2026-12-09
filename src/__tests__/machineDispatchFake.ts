/**
 * The machine dispatch register over an in-memory ledger, for unit tests: the REAL port (`src/live/machine/
 * dispatchStore.ts`), the real ledger orchestration and the real retired-file import, the database alone swapped
 * (`./ledgerFake.ts`). A plain fake, not a mock (`.claude/rules/testing.md`).
 */
import type { MachineDispatchStoreError } from "../live/machine/dispatchErrors.js";
import { machineDispatchImportFiles } from "../live/machine/dispatchHomeImport.js";
import {
  MACHINE_DISPATCH_LEDGER_ERRORS,
  type MachineDispatchPort,
  machineDispatchPortOver,
} from "../live/machine/dispatchStore.js";
import { type InMemoryLedger, inMemoryLedger } from "./ledgerFake.js";

/** The fixed instant every fake line is stamped with. */
const MACHINE_DISPATCH_FAKE_NOW = new Date("2026-12-09T00:00:00.000Z");

/** The port, and the in-memory ledger under it so a test can seed, inspect or break it. */
export interface InMemoryMachineDispatches {
  readonly port: MachineDispatchPort;
  readonly ledger: InMemoryLedger<MachineDispatchStoreError>;
}

/**
 * A dispatch register over an in-memory ledger.
 *
 * @param seed raw lines the store holds before any operation, in register order (the import marker is NOT claimed)
 * @returns the port and its ledger
 */
export function inMemoryMachineDispatches({ seed = [] }: { seed?: readonly string[] } = {}): InMemoryMachineDispatches {
  const ledger = inMemoryLedger<MachineDispatchStoreError>({
    errors: MACHINE_DISPATCH_LEDGER_ERRORS,
    importFiles: machineDispatchImportFiles,
    now: () => MACHINE_DISPATCH_FAKE_NOW,
    seed: seed.map((line) => ({ line, stream: "" })),
  });
  return { ledger, port: machineDispatchPortOver({ ledger }) };
}
