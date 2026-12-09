/**
 * The retired ownership record, `live/recipe/resync-owned.json`, read for the ONE-TIME import into the store's
 * `recipe-resync-owned` row (`./resyncOwnedPort.ts`). The ONLY place the ownership record touches a legacy path
 * (`stateHomePaths(...).live`): the register consults it while no row exists, and once a row exists never again.
 *
 * A file that is there and will not read refuses the import; one that reads and is not an ownership record is
 * `RESYNC_OWNED_INVALID` — never an empty set, which would make every managed row read as one nobody wrote.
 */
import { readFileSync } from "node:fs";
import { relative } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import { stateHomePaths } from "../../stateHome.js";
import { type ResyncError, ResyncErrors } from "./outcome.js";
import { decodeResyncOwned, type ResyncOwnedDocument } from "./ownershipRecord.js";

/**
 * The retired ownership record.
 *
 * @param home the state home
 * @returns the document, `undefined` when no file is there, or why the one there would not read
 */
export function resyncOwnedImport({ home }: { home: string }): Result<ResyncOwnedDocument | undefined, ResyncError> {
  const path = stateHomePaths({ home }).live.recipe.resyncOwnedJson;
  const source = relative(home, path);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (isAbsentError({ error, path })) {
      return ok(undefined);
    }
    return err(
      ResyncErrors.storeImportUnreadable({ detail: errorMessage({ error }), register: "resync-owned", source }),
    );
  }
  let value: unknown;
  try {
    value = safeJsonParse({ label: "resync ownership", text });
  } catch (error) {
    return err(ResyncErrors.ownedInvalid({ detail: `not JSON: ${errorMessage({ error })}`, source }));
  }
  return decodeResyncOwned({ source, value });
}
