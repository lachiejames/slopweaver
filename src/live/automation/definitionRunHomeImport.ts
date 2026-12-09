/**
 * The ONE read of the retired `$SLOPWEAVER_HOME/live/recipe/definition-runs.json`, handed to the definition-runs
 * register (`./definitionRunPort.ts`) as its one-time import. Consulted only while the store holds no
 * `recipe-definition-runs` row; once a row exists this file is never opened again, and a later hand edit of it is
 * ignored — the documented upgrade boundary.
 *
 * It decodes with the register's own decoder, so a retired file this build cannot read refuses exactly as it did
 * before the move (`RUNS_FILE_NOT_JSON`, `RUNS_FILE_WRONG_SCHEMA`, `RUNS_MAP_MISSING`, `RUN_ENTRY_UNREADABLE`) and
 * imports nothing.
 */
import { errorMessage } from "#lib/errorMessage.js";
import { readStrictFileIfPresent } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import { stateHomePaths } from "../../stateHome.js";
import { decodeRecipeDefinitionRunsDocument, type RecipeDefinitionRunsDocument } from "./definitionRunStore.js";
import { type RecipeError, RecipeErrors } from "./errors.js";
import { recipeStoreErrors } from "./storeErrors.js";

/**
 * Read the retired runs file the one-time import consults.
 *
 * @param home the state home whose retired file is read
 * @returns the document, `undefined` when no file is there, or why it would not read
 */
export function readRetiredDefinitionRuns({
  home,
}: {
  home: string;
}): Result<RecipeDefinitionRunsDocument | undefined, RecipeError> {
  const path = stateHomePaths({ home }).live.recipe.definitionRunsJson;
  const read = readStrictFileIfPresent({ operation: "read the retired definition-runs file", path });
  if (read.isErr()) {
    return err(
      recipeStoreErrors({ register: "definition-runs" }).importUnreadable({ detail: read.error.message, source: path }),
    );
  }
  if (read.value === null) {
    return ok(undefined);
  }
  let value: unknown;
  try {
    value = safeJsonParse({ label: path, text: read.value });
  } catch (cause) {
    return err(RecipeErrors.runsFileNotJson({ cause, detail: errorMessage({ error: cause }), path }));
  }
  return decodeRecipeDefinitionRunsDocument({ source: path, value });
}
