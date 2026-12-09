/**
 * The failure explanations register's port over the store's `recipe-failure-explanations` ledger
 * (`src/store/ledgerRegister.ts`): one line per explanation, in append order, the line appended last per firing
 * winning. The retired `failure-explanations.jsonl` is imported once, line for line
 * (`./failureExplanationHomeImport.ts`).
 */
import {
  type LedgerOperations,
  type LedgerSeams,
  ledgerRegister,
  productionLedgerSeams,
} from "../../store/ledgerRegister.js";
import type { RecipeError } from "./errors.js";
import { type FailureExplanation, parseFailureExplanation } from "./failureExplanation.js";
import { failureExplanationImportFiles } from "./failureExplanationHomeImport.js";
import { type RecipeLedgerPort, recipeLedgerErrors, recipeLedgerOver } from "./recipeLedgerPort.js";

/** The failure explanations register's port: append one, read every one with the lines that did not read. */
export type FailureExplanationPort = RecipeLedgerPort<FailureExplanation>;

/**
 * The ledger seams every port shares bar the connection: the retired file's listing and the errors.
 *
 * @returns the import listing and error factories
 */
export function failureExplanationDomainSeams(): Pick<LedgerSeams<RecipeError>, "errors" | "importFiles"> {
  return {
    errors: recipeLedgerErrors({ register: "failure-explanations" }),
    importFiles: failureExplanationImportFiles,
  };
}

/**
 * The port over whichever ledger operations it is handed.
 *
 * @param ledger the ledger's operations
 * @returns the port
 */
export function failureExplanationPortOver({
  ledger,
}: {
  ledger: LedgerOperations<RecipeError>;
}): FailureExplanationPort {
  return recipeLedgerOver({ label: "a failure explanation", ledger, parse: parseFailureExplanation });
}

/**
 * The production port: the store the home selects.
 *
 * @returns the failure explanations register's port
 */
export function failureExplanationPort(): FailureExplanationPort {
  return failureExplanationPortOver({
    ledger: ledgerRegister({
      seams: productionLedgerSeams({ ...failureExplanationDomainSeams(), ledger: "recipe-failure-explanations" }),
    }),
  });
}
