/**
 * The one-time import of the retired `$SLOPWEAVER_HOME/live/recipe/retirements.json` into the store's
 * `recipe-retirements` row — the only module that reads that file, consulted only while no row exists.
 */
import { errorMessage } from "../../lib/errorMessage.js";
import { err, ok, type Result } from "../../lib/result.js";
import { safeJsonParse } from "../../lib/safeJson.js";
import { stateHomePaths } from "../../stateHome.js";
import { retiredFileBytes } from "./recipeHomeImport.js";
import {
  type AutomationRetirementDocument,
  type AutomationRetirementStoreError,
  AutomationRetirementStoreErrors,
  decodeAutomationRetirementDocument,
} from "./retirementStore.js";

/**
 * Read the retired registry file under one home, as the document the import inserts.
 *
 * @param home the state home the retired file lives under
 * @returns the document, `undefined` when no file is there, or why it would not read or decode
 */
export function readRetiredAutomationRetirements({
  home,
}: {
  home: string;
}): Result<AutomationRetirementDocument | undefined, AutomationRetirementStoreError> {
  const path = stateHomePaths({ home }).live.recipe.retirementsJson;
  const bytes = retiredFileBytes({ path });
  if (bytes.isErr()) {
    return err(AutomationRetirementStoreErrors.unreadable({ cause: bytes.error.cause, path }));
  }
  if (bytes.value === null) {
    return ok(undefined);
  }
  let value: unknown;
  try {
    // A fatal decoder refuses bytes that are not UTF-8, where a lossy one would turn them into U+FFFD and pass.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.value);
    value = safeJsonParse({ label: "automation retirements", text });
  } catch (cause) {
    return err(AutomationRetirementStoreErrors.malformed({ issues: [errorMessage({ error: cause })], path }));
  }
  return decodeAutomationRetirementDocument({ source: path, value });
}
