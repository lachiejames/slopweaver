/**
 * The one-time import of the not-a-bump rulings' retired home file, `$SLOPWEAVER_HOME/live/vuln/not-a-bump.json`.
 *
 * The ONLY module that reads that path. `./notABumpStore.ts` hands it to the `vuln-not-a-bump` register as its
 * `readImport`, which consults it only while the store holds no row: the file is inserted at revision 1 and from
 * then on an edit of it changes nothing. An absent file is no rulings to import; a file that will not read, is not
 * JSON, or is not a ruling document refuses the import — a planner that read a broken file as empty would hand a
 * seat the very alert a ruling exists to keep out of the batch.
 */
import { errorMessage } from "#lib/errorMessage.js";
import { readStrictFileIfPresent } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import { stateHomePaths } from "../../stateHome.js";
import { decodeNotABumpDocument, type NotABumpDocument, type NotABumpError, NotABumpErrors } from "./notABumpStore.js";

/**
 * The retired home file the `vuln-not-a-bump` register imports once.
 *
 * @param home the state home the retired file sits under
 * @returns the document, `undefined` when no file is there, or why it would not read
 */
export function readNotABumpHomeImport({
  home,
}: {
  home: string;
}): Result<NotABumpDocument | undefined, NotABumpError> {
  const path = stateHomePaths({ home }).live.vuln.notABumpJson;
  const read = readStrictFileIfPresent({ operation: "read the retired not-a-bump rulings", path });
  if (read.isErr()) {
    return err(NotABumpErrors.unreadable({ source: path, why: read.error.message }));
  }
  if (read.value === null) {
    return ok(undefined);
  }
  let value: unknown;
  try {
    value = safeJsonParse({ label: "not-a-bump rulings", text: read.value });
  } catch (cause) {
    return err(NotABumpErrors.unreadable({ source: path, why: errorMessage({ error: cause }) }));
  }
  return decodeNotABumpDocument({ source: path, value });
}
