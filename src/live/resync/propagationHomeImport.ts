/**
 * The retired propagation directory, `live/recipe/propagation/`, read for its ONE-TIME import into the store's two
 * propagation registers (`./propagationStore.ts`):
 *
 * - `records/<propagationId>.json` → `recipe-propagation-records`, each under its file name's stem;
 * - `batch.json` (the open pass) and `batches/<batchId>.json` (each retired one) → `recipe-propagation-batches`, each
 *   under its batch id, carrying `retiredAtIso`: `null` for the open pass, and the retired file's modification time
 *   for a retired one — the instant its rename landed, read once here and never again.
 *
 * The ONLY place propagation touches a legacy path (`stateHomePaths(...).live`): the store consults these readers when
 * a register has no import marker, and never again.
 *
 * ## One rotten file neither blocks a register nor vanishes
 *
 * A file that is not JSON (or not a JSON object) imports as `{ legacyUnparseable: <reason> }`, which the decoders
 * reject, so it surfaces later as that one key's `FILE_INVALID` — and an open batch that will not decode still
 * refuses every pass, exactly as the corrupt `batch.json` did, rather than reading as "no pass open". A file or
 * directory that will not READ at all refuses the whole import.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isRecord } from "#lib/parsers.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import { stateHomePaths } from "../../stateHome.js";
import type { KeyedImportRecord } from "../../store/keyedRegister.js";
import type { ImportSource } from "../../store/registerImport.js";
import { LEGACY_UNPARSEABLE_FIELD } from "./propagationBatch.js";
import { type PropagationError, PropagationErrors } from "./propagationErrors.js";

/** A keyed register's import source, or the refusal. */
type KeyedImport = Result<ImportSource<KeyedImportRecord>, PropagationError>;

/** One legacy file, read: its path, text and modification time. */
interface ReadFile {
  readonly path: string;
  readonly name: string;
  readonly text: string;
  readonly mtime: Date;
}

/**
 * A file's text as the JSON object it holds, or the stand-in the decoders reject.
 *
 * @param text the file's text
 * @param label what the text is
 * @returns the object, or `{ legacyUnparseable: <reason> }`
 */
function objectDocument({ text, label }: { text: string; label: string }): Readonly<Record<string, unknown>> {
  let value: unknown;
  try {
    value = safeJsonParse({ label, text });
  } catch (error) {
    return { [LEGACY_UNPARSEABLE_FIELD]: `not JSON: ${errorMessage({ error })}` };
  }
  if (!isRecord(value)) {
    return { [LEGACY_UNPARSEABLE_FIELD]: "not a JSON object" };
  }
  return value;
}

/**
 * The `*.json` files of one directory, read, sorted by name. An absent directory holds none.
 *
 * @param dir the directory
 * @param home the state home, so a refusal names the path relative to it
 * @returns the files, or the refusal naming the path that would not read
 */
function jsonFiles({ dir, home }: { dir: string; home: string }): Result<readonly ReadFile[], PropagationError> {
  let names: readonly string[];
  try {
    names = readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .toSorted();
  } catch (error) {
    if (isAbsentError({ error, path: dir })) {
      return ok([]);
    }
    return err(PropagationErrors.importUnreadable({ detail: errorMessage({ error }), source: relative(home, dir) }));
  }
  const files: ReadFile[] = [];
  for (const name of names) {
    const read = oneFile({ home, path: join(dir, name) });
    if (read.isErr()) {
      return err(read.error);
    }
    if (read.value !== undefined) {
      files.push(read.value);
    }
  }
  return ok(files);
}

/**
 * One file, read, or `undefined` when it is not there.
 *
 * @param path the file
 * @param home the state home
 * @returns the file, `undefined` when absent, or the refusal
 */
function oneFile({ path, home }: { path: string; home: string }): Result<ReadFile | undefined, PropagationError> {
  try {
    const text = readFileSync(path, "utf8");
    return ok({ mtime: statSync(path).mtime, name: basename(path), path, text });
  } catch (error) {
    if (isAbsentError({ error, path })) {
      return ok(undefined);
    }
    return err(PropagationErrors.importUnreadable({ detail: errorMessage({ error }), source: relative(home, path) }));
  }
}

/** The import source over a list of records: `absent` when there are none. */
function sourceOf({ records }: { records: readonly KeyedImportRecord[] }): ImportSource<KeyedImportRecord> {
  return records.length === 0 ? { state: "absent" } : { records, state: "present" };
}

/**
 * The retired per-sync records, `records/<propagationId>.json`.
 *
 * @param home the state home
 * @returns each record under its file name's stem, or the refusal
 */
export function propagationRecordsImport({ home }: { home: string }): KeyedImport {
  const files = jsonFiles({ dir: join(stateHomePaths({ home }).live.recipe.propagationDir, "records"), home });
  if (files.isErr()) {
    return err(files.error);
  }
  return ok(
    sourceOf({
      records: files.value.map((file) => {
        const key = file.name.slice(0, -".json".length);
        return { key, updatedAt: file.mtime, value: objectDocument({ label: `propagation ${key}`, text: file.text }) };
      }),
    }),
  );
}

/**
 * The retired batches: `batch.json`, the open pass, under its own `batchId` (or `batch.json` when it carries none),
 * and every `batches/<batchId>.json`, retired at its file's modification time. A retired file wins a key both claim.
 *
 * @param home the state home
 * @returns each batch, or the refusal
 */
export function propagationBatchesImport({ home }: { home: string }): KeyedImport {
  const dir = stateHomePaths({ home }).live.recipe.propagationDir;
  const retired = jsonFiles({ dir: join(dir, "batches"), home });
  if (retired.isErr()) {
    return err(retired.error);
  }
  const open = oneFile({ home, path: join(dir, "batch.json") });
  if (open.isErr()) {
    return err(open.error);
  }
  const records: KeyedImportRecord[] = retired.value.map((file) => ({
    key: file.name.slice(0, -".json".length),
    updatedAt: file.mtime,
    value: {
      ...objectDocument({ label: `retired propagation batch ${file.name}`, text: file.text }),
      retiredAtIso: file.mtime.toISOString(),
    },
  }));
  if (open.value !== undefined) {
    const document = objectDocument({ label: "propagation batch", text: open.value.text });
    const batchId = document["batchId"];
    const key = typeof batchId === "string" && batchId !== "" ? batchId : "batch.json";
    if (!records.some((record) => record.key === key)) {
      records.push({ key, updatedAt: open.value.mtime, value: { ...document, retiredAtIso: null } });
    }
  }
  return ok(sourceOf({ records }));
}
