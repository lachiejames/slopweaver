/**
 * The one-time import of the retired `$SLOPWEAVER_HOME/live/recipe/switches.jsonl` into the store's `recipe-switches`
 * ledger — the only module that names that file, consulted only while the ledger has no import marker. Its lines are
 * copied verbatim by the ledger adapter, never decoded.
 */
import { ok, type Result } from "../../lib/result.js";
import { stateHomePaths } from "../../stateHome.js";
import type { LedgerImportFile } from "../../store/ledgerRegister.js";
import { singleStreamImportFile } from "./recipeHomeImport.js";
import type { SwitchStoreError } from "./rowSwitch.js";

/**
 * The retired switch journal's one file.
 *
 * @param home the state home the retired file lives under
 * @returns the file to import, which the import skips when it is not there
 */
export function rowSwitchImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], SwitchStoreError> {
  return ok([singleStreamImportFile({ home, path: stateHomePaths({ home }).live.recipe.switchesJsonl })]);
}
