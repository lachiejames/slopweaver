/**
 * The ownership record: which managed resync ids this install's `register-resyncs` recorded writing, so a delisting
 * or a retirement removes only a row this registrar wrote. It lives in the store's `recipe-resync-owned` row
 * (`./resyncOwnedPort.ts`); this module is its document and decoder, shared by the stored row and the retired
 * `live/recipe/resync-owned.json` the one-time import reads (`./resyncOwnedHomeImport.ts`).
 *
 * Both writers take the definition hold lock: `register-resyncs` (`./registrationStore.ts`) and `automation retire`
 * (`./retiredRowFile.ts`). Each reads the record under that lock and replaces the whole set by one compare-and-set
 * pinned to the revision it read.
 */
import { isRecord } from "../../lib/parsers.js";
import { err, ok, type Result } from "../../lib/result.js";
import { type ResyncError, ResyncErrors } from "./outcome.js";

/** The ownership document as stored. */
export interface ResyncOwnedDocument {
  readonly schemaVersion: 1;
  readonly recipeIds: readonly string[];
}

/**
 * Decode one ownership document — the stored row's, or the retired file's.
 *
 * Strict: an entry that is not a string refuses the whole record rather than being dropped, because a dropped id is
 * a row this registrar wrote and would then never delist.
 *
 * @param value the parsed JSON
 * @param source where it was read, for the refusal
 * @returns the document with its ids sorted, or why it is not one
 */
export function decodeResyncOwned({
  value,
  source,
}: {
  value: unknown;
  source: string;
}): Result<ResyncOwnedDocument, ResyncError> {
  const ids = isRecord(value) ? value["recipeIds"] : undefined;
  if (!Array.isArray(ids)) {
    return err(ResyncErrors.ownedInvalid({ detail: "it holds no `recipeIds` list", source }));
  }
  const recipeIds: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string") {
      return err(ResyncErrors.ownedInvalid({ detail: "a `recipeIds` entry is not a string", source }));
    }
    recipeIds.push(id);
  }
  return ok({ recipeIds: recipeIds.toSorted(), schemaVersion: 1 });
}

/**
 * The document a replacement writes: every id now owned, sorted and once each.
 *
 * @param recipeIds every id now owned
 * @returns the document
 */
export function ownedDocumentOf({ recipeIds }: { recipeIds: Iterable<string> }): ResyncOwnedDocument {
  return { recipeIds: [...new Set(recipeIds)].toSorted(), schemaVersion: 1 };
}
