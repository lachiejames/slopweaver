/**
 * The ownership record, `resync-owned.json`: which managed resync ids this install's `register-resyncs` recorded
 * writing, so a delisting or a retirement removes only a file this registrar wrote.
 *
 * Both writers take the definition hold lock: `register-resyncs` (`./registrationStore.ts`) and `automation retire`
 * (`./retiredRowFile.ts`). Each reads the record under that lock and writes the whole set back from that read.
 */
import { readFileSync } from "node:fs";

import { errorMessage } from "../../lib/errorMessage.js";
import { isRecord } from "../../lib/parsers.js";
import { safeJsonParse, safeJsonStringify } from "../../lib/safeJson.js";
import { writeFileAtomic } from "../../lib/writeAtomic.js";

/** The ownership file as read: never written, read, or present and not readable as an ownership record. */
export type OwnershipRecord =
  | { readonly kind: "absent" }
  | { readonly kind: "read"; readonly recipeIds: readonly string[] }
  | { readonly kind: "unreadable"; readonly why: string };

/**
 * Read the ownership file, telling a file that is not there apart from one that is there and cannot be read.
 *
 * @param ownedPath the ownership file, from `stateHome.ts`'s `live.recipe.resyncOwnedJson`
 * @returns the owned ids, sorted, or which of the two ways the file named none
 */
export function readOwnershipRecord({ ownedPath }: { readonly ownedPath: string }): OwnershipRecord {
  let text: string;
  try {
    text = readFileSync(ownedPath, "utf8");
  } catch (cause) {
    return isRecord(cause) && cause["code"] === "ENOENT"
      ? { kind: "absent" }
      : { kind: "unreadable", why: errorMessage({ error: cause }) };
  }
  let decoded: unknown;
  try {
    decoded = safeJsonParse({ label: "resync ownership", text });
  } catch (cause) {
    return { kind: "unreadable", why: errorMessage({ error: cause }) };
  }
  const ids = isRecord(decoded) ? decoded["recipeIds"] : undefined;
  if (!Array.isArray(ids)) {
    return { kind: "unreadable", why: "it holds no `recipeIds` list" };
  }
  return { kind: "read", recipeIds: ids.filter((id): id is string => typeof id === "string").toSorted() };
}

/**
 * The recipe ids a previous pass on this install recorded writing.
 *
 * An unreadable or absent file is an empty list rather than a failure: a fresh install has owned nothing,
 * and refusing here would stop the first registration ever running. A reader that must say which of the two it
 * met reads {@link readOwnershipRecord} instead.
 *
 * @param ownedPath the ownership file, from `stateHome.ts`'s `live.recipe.resyncOwnedJson`
 * @returns the owned ids, sorted
 */
export function readOwnedResyncIds({ ownedPath }: { readonly ownedPath: string }): readonly string[] {
  const record = readOwnershipRecord({ ownedPath });
  return record.kind === "read" ? record.recipeIds : [];
}

/**
 * Record which recipe ids this install's registrar owns, replacing the whole set. Throws on a filesystem failure.
 *
 * @param ownedPath the ownership file, from `stateHome.ts`'s `live.recipe.resyncOwnedJson`
 * @param recipeIds every id now owned
 */
export function writeOwnedResyncIds({
  ownedPath,
  recipeIds,
}: {
  readonly ownedPath: string;
  readonly recipeIds: Iterable<string>;
}): void {
  writeFileAtomic({
    contents: safeJsonStringify({
      label: "resync ownership",
      value: { recipeIds: [...recipeIds].toSorted(), schemaVersion: 1 },
    }),
    path: ownedPath,
  });
}
