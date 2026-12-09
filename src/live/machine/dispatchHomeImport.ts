/**
 * The machine dispatch register's retired home file, read ONCE by the store's import and never again:
 * `$SLOPWEAVER_HOME/live/machine/dispatches.jsonl`.
 *
 * This is the only module that names that path. Its lines are copied verbatim by the ledger import
 * (`src/store/ledgerImport.ts`), so the fold and its sticky settlement rules read exactly the lines the file held.
 */
import { relative } from "node:path";

import { ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../../stateHome.js";
import type { LedgerImportFile } from "../../store/ledgerRegister.js";
import type { MachineDispatchStoreError } from "./dispatchErrors.js";

/**
 * The retired register file, as the one file the `machine-dispatches` ledger imports.
 *
 * @param home the Slopweaver home
 * @returns the register file, in the single (`''`) stream
 */
export function machineDispatchImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], MachineDispatchStoreError> {
  const path = stateHomePaths({ home }).live.machine.dispatchesJsonl;
  return ok([{ path, relativePath: relative(home, path), stream: "" }]);
}
