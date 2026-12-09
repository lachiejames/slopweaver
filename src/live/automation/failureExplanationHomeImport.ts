/**
 * The one-time import of the retired `$SLOPWEAVER_HOME/live/recipe/failure-explanations.jsonl` into the store's
 * `recipe-failure-explanations` ledger — the only module that names that file, consulted only while the ledger has no
 * import marker. Its lines are copied verbatim by the ledger adapter, never decoded.
 */
import { ok, type Result } from "../../lib/result.js";
import { stateHomePaths } from "../../stateHome.js";
import type { LedgerImportFile } from "../../store/ledgerRegister.js";
import type { RecipeError } from "./errors.js";
import { singleStreamImportFile } from "./recipeHomeImport.js";

/**
 * The retired failure explanations register's one file.
 *
 * @param home the state home the retired file lives under
 * @returns the file to import, which the import skips when it is not there
 */
export function failureExplanationImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], RecipeError> {
  return ok([singleStreamImportFile({ home, path: stateHomePaths({ home }).live.recipe.failureExplanationsJsonl })]);
}
