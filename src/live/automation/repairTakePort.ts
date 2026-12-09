/**
 * The repairs register's port over the store's `recipe-repairs` ledger (`src/store/ledgerRegister.ts`): one line per
 * take, in append order. The retired `repairs.jsonl` is imported once, line for line (`./repairTakeHomeImport.ts`).
 */
import {
  type LedgerOperations,
  type LedgerSeams,
  ledgerRegister,
  productionLedgerSeams,
} from "../../store/ledgerRegister.js";
import type { RecipeError } from "./errors.js";
import { type RecipeLedgerPort, recipeLedgerErrors, recipeLedgerOver } from "./recipeLedgerPort.js";
import { parseRepairTake, type RepairTake } from "./repairTake.js";
import { repairTakeImportFiles } from "./repairTakeHomeImport.js";

/** The repairs register's port: append a take, read every take with the lines that did not read as one. */
export type RepairTakePort = RecipeLedgerPort<RepairTake>;

/**
 * The ledger seams every port shares bar the connection: the retired file's listing and the errors.
 *
 * @returns the import listing and error factories
 */
export function repairTakeDomainSeams(): Pick<LedgerSeams<RecipeError>, "errors" | "importFiles"> {
  return { errors: recipeLedgerErrors({ register: "repairs" }), importFiles: repairTakeImportFiles };
}

/**
 * The port over whichever ledger operations it is handed.
 *
 * @param ledger the ledger's operations
 * @returns the port
 */
export function repairTakePortOver({ ledger }: { ledger: LedgerOperations<RecipeError> }): RepairTakePort {
  return recipeLedgerOver({ label: "an automation repair take", ledger, parse: parseRepairTake });
}

/**
 * The production port: the store the home selects.
 *
 * @returns the repairs register's port
 */
export function repairTakePort(): RepairTakePort {
  return repairTakePortOver({
    ledger: ledgerRegister({ seams: productionLedgerSeams({ ...repairTakeDomainSeams(), ledger: "recipe-repairs" }) }),
  });
}
