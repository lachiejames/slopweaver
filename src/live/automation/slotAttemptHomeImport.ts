/**
 * The retired `live/recipe/slot-attempts/`, `live/recipe/postings/` and `live/recipe/metrics-push/` directories, read
 * for their ONE-TIME import into the store's `recipe-slot-attempts`, `recipe-postings` and `recipe-metrics-push`
 * registers. The only place those three registers touch a legacy path (`stateHomePaths(...).live`): a register
 * consults its reader here when it has no import marker, and never again.
 *
 * ## The key is the file's own name
 *
 * A slot row and a posting are both `<slotAttemptKey>.json`, so the key is the file name without `.json` and the
 * import is a rename-free copy. A metrics payload is `<recipeId>/<utcDay>.json`, keyed `<recipeId>/<utcDay>`.
 *
 * ## One rotten file neither blocks a register nor vanishes
 *
 * A file that is not JSON imports as `{ unparseableImport: <reason> }`, which every decoder here rejects, so it
 * surfaces later as that one key's unreadable row — a slot row exactly as a corrupt file did: a REFUSAL, never "never
 * attempted". A file that will not READ at all refuses the whole import, because its bytes cannot be carried.
 * The file's modification time becomes the row's `updated_at`.
 */
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../../stateHome.js";
import type { KeyedImportRecord } from "../../store/keyedRegister.js";
import type { ImportSource } from "../../store/registerImport.js";

/** The field a file that was not JSON imports under; every decoder of these registers rejects a document carrying it. */
export const UNPARSEABLE_IMPORT_FIELD = "unparseableImport";

/** Why a directory, or one file in it, would not read. */
export interface DirectoryImportProblem {
  readonly source: string;
  readonly detail: string;
}

/**
 * A file's bytes as the JSON value they hold, or the stand-in its decoder rejects. Strict UTF-8: a repaired byte is a
 * row misread, so a file carrying an invalid byte imports as unreadable rather than as what a lenient decode made of it.
 */
function jsonDocument({ bytes }: { bytes: Buffer }): unknown {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    return { [UNPARSEABLE_IMPORT_FIELD]: `not UTF-8: ${errorMessage({ error })}` };
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    return { [UNPARSEABLE_IMPORT_FIELD]: `not JSON: ${errorMessage({ error })}` };
  }
}

/**
 * The names in one directory, `undefined` when it is not there.
 *
 * @param directory the directory
 * @returns the entry names sorted, undefined when absent, or why it would not list
 */
function listedNames({
  directory,
}: {
  directory: string;
}): Result<readonly string[] | undefined, DirectoryImportProblem> {
  try {
    return ok(readdirSync(directory).toSorted());
  } catch (error) {
    if (isAbsentError({ error, path: directory })) {
      return ok(undefined);
    }
    return err({ detail: errorMessage({ error }), source: directory });
  }
}

/**
 * One file as an import record under `key`. Anything but a regular file — a FIFO would block the import forever — is
 * never opened, and imports as that key's unreadable row.
 *
 * @param path the file
 * @param key the key its row takes
 * @returns the record, or why the file would not read
 */
function fileRecord({ path, key }: { path: string; key: string }): Result<KeyedImportRecord, DirectoryImportProblem> {
  try {
    const stats = lstatSync(path);
    if (!stats.isFile()) {
      return ok({ key, updatedAt: stats.mtime, value: { [UNPARSEABLE_IMPORT_FIELD]: "not a regular file" } });
    }
    return ok({ key, updatedAt: stats.mtime, value: jsonDocument({ bytes: readFileSync(path) }) });
  } catch (error) {
    return err({ detail: errorMessage({ error }), source: path });
  }
}

/**
 * Every `<key>.json` in one directory, keyed by its name: absent when the directory is not there.
 *
 * @param directory the retired directory
 * @param keyPrefix what each key is prefixed with (`<recipeId>/` for a metrics payload), empty otherwise
 * @returns the import source, or the first file that would not read
 */
function jsonDirectoryImport({
  directory,
  keyPrefix,
}: {
  directory: string;
  keyPrefix: string;
}): Result<ImportSource<KeyedImportRecord>, DirectoryImportProblem> {
  const names = listedNames({ directory });
  if (names.isErr()) {
    return err(names.error);
  }
  if (names.value === undefined) {
    return ok({ state: "absent" });
  }
  const records: KeyedImportRecord[] = [];
  for (const name of names.value.filter((entry) => entry.endsWith(".json"))) {
    const record = fileRecord({ key: `${keyPrefix}${name.slice(0, -".json".length)}`, path: join(directory, name) });
    if (record.isErr()) {
      return err(record.error);
    }
    records.push(record.value);
  }
  return ok({ records, state: "present" });
}

/**
 * The retired slot-attempt files, keyed by their `slotAttemptKey` file name.
 *
 * @param home the state home whose retired directory is read
 * @returns the import source, or the first file that would not read
 */
export function readSlotAttemptImport({
  home,
}: {
  home: string;
}): Result<ImportSource<KeyedImportRecord>, DirectoryImportProblem> {
  return jsonDirectoryImport({ directory: stateHomePaths({ home }).live.recipe.slotAttemptsDir, keyPrefix: "" });
}

/**
 * The retired posting records, keyed by their `slotAttemptKey` file name.
 *
 * @param home the state home whose retired directory is read
 * @returns the import source, or the first file that would not read
 */
export function readPostingImport({
  home,
}: {
  home: string;
}): Result<ImportSource<KeyedImportRecord>, DirectoryImportProblem> {
  return jsonDirectoryImport({ directory: stateHomePaths({ home }).live.recipe.postingsDir, keyPrefix: "" });
}

/**
 * The retired metrics payloads, one directory per recipe, keyed `<recipeId>/<utcDay>`.
 *
 * @param home the state home whose retired directory is read
 * @returns the import source, or the first directory or file that would not read
 */
export function readMetricsPushImport({
  home,
}: {
  home: string;
}): Result<ImportSource<KeyedImportRecord>, DirectoryImportProblem> {
  const root = stateHomePaths({ home }).live.recipe.metricsPushDir;
  const recipes = listedNames({ directory: root });
  if (recipes.isErr()) {
    return err(recipes.error);
  }
  if (recipes.value === undefined) {
    return ok({ state: "absent" });
  }
  const records: KeyedImportRecord[] = [];
  for (const recipeId of recipes.value) {
    const recipe = recipeMetricsRecords({ recipeId, root });
    if (recipe.isErr()) {
      return err(recipe.error);
    }
    for (const record of recipe.value) {
      records.push(record);
    }
  }
  return ok({ records, state: "present" });
}

/** One recipe's retired payloads, none when its entry is not a directory, or the first that would not read. */
function recipeMetricsRecords({
  root,
  recipeId,
}: {
  root: string;
  recipeId: string;
}): Result<readonly KeyedImportRecord[], DirectoryImportProblem> {
  const directory = join(root, recipeId);
  let isDirectory: boolean;
  try {
    isDirectory = statSync(directory).isDirectory();
  } catch (error) {
    return err({ detail: errorMessage({ error }), source: directory });
  }
  if (!isDirectory) {
    return ok([]);
  }
  return jsonDirectoryImport({ directory, keyPrefix: `${recipeId}/` }).map((recipe) =>
    recipe.state === "present" ? recipe.records : [],
  );
}
