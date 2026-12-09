/**
 * The retired resync records, `live/recipe/resync-state/<recipeId>.json`, read for their ONE-TIME import into the
 * store's `recipe-resync-state` register (`./resyncStatePort.ts`). The ONLY place the resync records touch a legacy
 * path (`stateHomePaths(...).live`): the store consults this reader when the register has no import marker, and never
 * again.
 *
 * ## One rotten record neither blocks the register nor vanishes
 *
 * A record that is not JSON imports as `{ unparseableImport: <reason> }`, which the resync decoder rejects, so it
 * surfaces later as that one target's `RESYNC_STATE_CORRUPT` — exactly as the corrupt file surfaced for its own row.
 * A file or directory that will not READ at all (a permission error) refuses the whole import, because its bytes
 * cannot be carried. Each record keeps its file's modification time as the row's `updated_at`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import { stateHomePaths } from "../../stateHome.js";
import type { KeyedImportRecord } from "../../store/keyedRegister.js";
import type { ImportSource } from "../../store/registerImport.js";
import { type ResyncError, ResyncErrors } from "./outcome.js";
import { UNPARSEABLE_IMPORT_FIELD } from "./outcomeStore.js";

/**
 * A file's text as the JSON value it holds, or the stand-in the decoder rejects.
 *
 * @param text the file's text
 * @param label what the text is, for the parse's own refusal
 * @returns the parsed value, or `{ unparseableImport: <reason> }`
 */
function jsonDocument({ text, label }: { text: string; label: string }): unknown {
  try {
    return safeJsonParse({ label, text });
  } catch (error) {
    return { [UNPARSEABLE_IMPORT_FIELD]: `not JSON: ${errorMessage({ error })}` };
  }
}

/**
 * The retired per-target resync records, each under its file name's stem.
 *
 * @param home the state home
 * @returns every record, `absent` when there were none, or the refusal naming the path that would not read
 */
export function resyncStateImport({ home }: { home: string }): Result<ImportSource<KeyedImportRecord>, ResyncError> {
  const dir = stateHomePaths({ home }).live.recipe.resyncStateDir;
  const refuse = ({ error, path }: { error: unknown; path: string }): Result<never, ResyncError> =>
    err(
      ResyncErrors.storeImportUnreadable({
        detail: errorMessage({ error }),
        register: "resync-state",
        source: relative(home, path),
      }),
    );
  let names: readonly string[];
  try {
    names = readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .toSorted();
  } catch (error) {
    if (isAbsentError({ error, path: dir })) {
      return ok({ state: "absent" });
    }
    return refuse({ error, path: dir });
  }
  const records: KeyedImportRecord[] = [];
  for (const name of names) {
    const path = join(dir, name);
    try {
      const text = readFileSync(path, "utf8");
      const key = name.slice(0, -".json".length);
      records.push({
        key,
        updatedAt: statSync(path).mtime,
        value: jsonDocument({ label: `resync state ${key}`, text }),
      });
    } catch (error) {
      return refuse({ error, path });
    }
  }
  return ok(records.length === 0 ? { state: "absent" } : { records, state: "present" });
}
