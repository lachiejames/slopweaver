/**
 * The one-time import of the retired `$SLOPWEAVER_HOME/live/recipe/own-repositories.json` into the store's
 * `recipe-own-repositories` row — the only module that reads that file, consulted only while no row exists.
 */
import { errorMessage } from "../../lib/errorMessage.js";
import { err, ok, type Result } from "../../lib/result.js";
import { safeJsonParse } from "../../lib/safeJson.js";
import { stateHomePaths } from "../../stateHome.js";
import {
  decodeOwnRepositoryDocument,
  type OwnRepositoryDocument,
  type OwnRepositoryStoreError,
  OwnRepositoryStoreErrors,
} from "./ownRepositoryStore.js";
import { retiredFileBytes } from "./recipeHomeImport.js";

/**
 * Read the retired history file under one home, as the document the import inserts.
 *
 * @param home the state home the retired file lives under
 * @returns the document, `undefined` when no file is there, or why it would not read or decode
 */
export function readRetiredOwnRepositories({
  home,
}: {
  home: string;
}): Result<OwnRepositoryDocument | undefined, OwnRepositoryStoreError> {
  const path = stateHomePaths({ home }).live.recipe.ownRepositoriesJson;
  const bytes = retiredFileBytes({ path });
  if (bytes.isErr()) {
    return err(OwnRepositoryStoreErrors.unreadable({ cause: bytes.error.cause, path }));
  }
  if (bytes.value === null) {
    return ok(undefined);
  }
  let value: unknown;
  try {
    value = safeJsonParse({
      label: "own repositories",
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes.value),
    });
  } catch (cause) {
    return err(OwnRepositoryStoreErrors.malformed({ path, why: errorMessage({ error: cause }) }));
  }
  return decodeOwnRepositoryDocument({ source: path, value });
}
