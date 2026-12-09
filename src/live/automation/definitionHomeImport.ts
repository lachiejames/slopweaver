/**
 * The ONE read of the retired definitions directory, `$SLOPWEAVER_HOME/live/recipe/definitions/`, made by the
 * one-time import into the store's `recipe-definitions` register (`./definitionPort.ts`). Nothing else in this
 * build opens that directory: after the import its marker makes the directory inert, and a later edit to a file in
 * it is ignored (the documented upgrade boundary).
 *
 * ## The key is the recipe id, so a misnamed or duplicated file cannot survive the import
 *
 * Each `*.json` file becomes ONE row keyed by the `recipeId` it carries (its filename stem when it carries none —
 * a row the decoder rejects, imported as-is so it is reported rather than lost). Two files resolving to one key are
 * the ambiguity the directory allowed and the register cannot hold: the import refuses WHOLE with
 * `RECIPE_DEFINITIONS_IMPORT_AMBIGUOUS` naming both files, rather than silently picking one. A file that will not
 * read or is not JSON refuses the import naming the file. Each file's modification time becomes its row's
 * `updatedAt`, which is what the Automations page used to read off the file.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "../../lib/errorMessage.js";
import { isRecord } from "../../lib/parsers.js";
import { err, ok, type Result } from "../../lib/result.js";
import { safeJsonParse } from "../../lib/safeJson.js";
import { stateHomePaths } from "../../stateHome.js";
import type { KeyedImportRecord } from "../../store/keyedRegister.js";
import type { ImportSource } from "../../store/registerImport.js";
import type { RecipeError } from "./errors.js";
import { RecipeStoreErrors, recipeStoreErrors } from "./storeErrors.js";

/** One file's record and the file it came from, before the keys are checked for a collision. */
interface ImportedFile {
  readonly file: string;
  readonly record: KeyedImportRecord;
}

/** The key one file's row takes: the recipe id it carries, else its filename stem. */
function definitionImportKey({ file, value }: { file: string; value: unknown }): string {
  if (isRecord(value) && typeof value["recipeId"] === "string" && value["recipeId"] !== "") {
    return value["recipeId"];
  }
  const stem = file.slice(0, -".json".length);
  return stem === "" ? file : stem;
}

/** Read one file into its record, or the refusal naming it. */
function importedFile({ directory, file }: { directory: string; file: string }): Result<ImportedFile, RecipeError> {
  const path = join(directory, file);
  const errors = recipeStoreErrors({ register: "definitions" });
  let text: string;
  let modified: Date;
  try {
    text = readFileSync(path, "utf8");
    modified = statSync(path).mtime;
  } catch (cause) {
    return err(errors.importUnreadable({ detail: `it did not read: ${errorMessage({ error: cause })}`, source: path }));
  }
  let value: unknown;
  try {
    value = safeJsonParse({ label: `recipe definition ${file}`, text });
  } catch (cause) {
    return err(errors.importUnreadable({ detail: `it is not JSON: ${errorMessage({ error: cause })}`, source: path }));
  }
  return ok({ file, record: { key: definitionImportKey({ file, value }), updatedAt: modified, value } });
}

/** The retired directory's `.json` names in order, `undefined` when it is not there, or why it would not list. */
function definitionFileNames({ directory }: { directory: string }): Result<readonly string[] | undefined, RecipeError> {
  try {
    return ok(
      readdirSync(directory)
        .filter((name) => name.endsWith(".json"))
        .toSorted(),
    );
  } catch (cause) {
    if (isRecord(cause) && cause["code"] === "ENOENT") {
      return ok(undefined);
    }
    return err(
      recipeStoreErrors({ register: "definitions" }).importUnreadable({
        detail: `it did not list: ${errorMessage({ error: cause })}`,
        source: directory,
      }),
    );
  }
}

/** One record per recipe id, or the refusal naming every file when two files claim one id. */
function uniquelyKeyed({
  files,
}: {
  files: readonly ImportedFile[];
}): Result<readonly KeyedImportRecord[], RecipeError> {
  const byKey = new Map<string, ImportedFile[]>();
  for (const file of files) {
    const claimed = byKey.get(file.record.key);
    if (claimed === undefined) {
      byKey.set(file.record.key, [file]);
    } else {
      claimed.push(file);
    }
  }
  for (const [recipeId, claims] of byKey) {
    if (claims.length > 1) {
      return err(RecipeStoreErrors.definitionsImportAmbiguous({ files: claims.map((entry) => entry.file), recipeId }));
    }
  }
  return ok([...byKey.values()].map((claims) => claims[0]!.record));
}

/** Every record of the retired definitions directory, refused whole when two files claim one recipe id. */
function readDefinitionImportDirectory({
  directory,
}: {
  directory: string;
}): Result<ImportSource<KeyedImportRecord>, RecipeError> {
  const names = definitionFileNames({ directory });
  if (names.isErr()) {
    return err(names.error);
  }
  if (names.value === undefined) {
    return ok({ state: "absent" });
  }
  const files: ImportedFile[] = [];
  for (const file of names.value) {
    const read = importedFile({ directory, file });
    if (read.isErr()) {
      return err(read.error);
    }
    files.push(read.value);
  }
  return uniquelyKeyed({ files }).map((records) => ({ records, state: "present" as const }));
}

/**
 * The one-time import's read for one home: its retired definitions directory.
 *
 * @param home the state home whose retired directory is read
 * @returns the import source, or the refusal
 */
export function readDefinitionHomeImport({
  home,
}: {
  home: string;
}): Result<ImportSource<KeyedImportRecord>, RecipeError> {
  return readDefinitionImportDirectory({ directory: stateHomePaths({ home }).live.recipe.definitionsDir });
}
