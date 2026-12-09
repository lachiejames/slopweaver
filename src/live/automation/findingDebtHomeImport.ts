/**
 * The one-time import of the retired `$SLOPWEAVER_HOME/live/recipe/finding-debt/` directory into the store's
 * `recipe-finding-debts` register — the only module that reads it, consulted only while the register has no import
 * marker.
 *
 * Each `<finding>.json` becomes the row keyed `<finding>`, holding the file's parsed JSON as-is; the decoder judges it
 * on every read (`./findingDebt.ts`). A file that will not read as JSON — torn, not UTF-8, a FIFO — is NOT allowed to
 * refuse the whole import, nor to vanish: it imports as a marker document naming why, which no read takes for a debt,
 * so it is named in `unread` exactly as the file was. A directory that is not there owes nothing; one that is there
 * and will not list (a file at its path, a dangling link) refuses the import, since nothing owed would be known.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "../../lib/errorMessage.js";
import { isAbsentError, nonBlockingFileBytes } from "../../lib/presentFile.js";
import { err, ok, type Result } from "../../lib/result.js";
import { safeJsonParse } from "../../lib/safeJson.js";
import type { KeyedImportRecord } from "../../store/keyedRegister.js";
import type { ImportSource } from "../../store/registerImport.js";
import { stateHomePaths } from "../../stateHome.js";
import type { RecipeError } from "./errors.js";
import { recipeStoreErrors } from "./storeErrors.js";

/** The suffix every debt file carries. */
const SUFFIX = ".json";

/**
 * One retired debt file as the value its row imports: the parsed JSON, or a marker naming why it would not parse.
 *
 * @param path the file
 * @returns the value to store
 */
function retiredDebtValue({ path }: { path: string }): unknown {
  try {
    // Non-blocking, since a FIFO would hang the read, and strict, since a repaired byte is a debt misread.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(nonBlockingFileBytes({ path }));
    return safeJsonParse({ label: path, text });
  } catch (cause) {
    return { retiredFileUnreadable: errorMessage({ error: cause }) };
  }
}

/**
 * Read the retired debt directory under one home, as the records the import inserts.
 *
 * @param home the state home the retired directory lives under
 * @returns `absent` when no directory is there, every debt file's record otherwise, or why it would not list
 */
export function readRetiredFindingDebts({
  home,
}: {
  home: string;
}): Result<ImportSource<KeyedImportRecord>, RecipeError> {
  const dir = stateHomePaths({ home }).live.recipe.findingDebtDir;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (cause) {
    if (isAbsentError({ error: cause, path: dir })) {
      return ok({ state: "absent" });
    }
    return err(
      recipeStoreErrors({ register: "finding-debts" }).importUnreadable({
        detail: `would not list: ${errorMessage({ error: cause })}`,
        source: dir,
      }),
    );
  }
  const records = names
    .filter((name) => name.endsWith(SUFFIX) && name.length > SUFFIX.length)
    .toSorted()
    .map((name) => ({ key: name.slice(0, -SUFFIX.length), value: retiredDebtValue({ path: join(dir, name) }) }));
  return ok({ records, state: "present" });
}
