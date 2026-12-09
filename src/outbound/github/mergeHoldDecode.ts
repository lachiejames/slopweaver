/**
 * The STRICT reading of the merge hold document, which the store row and its one-time import both go through.
 *
 * Apart from `./mergeHold.ts` because that module is a shared leaf of the manifest barrel — `github hold`'s usage line
 * quotes its stale threshold — and a leaf the barrel reaches may not load `neverthrow`
 * (`src/__tests__/unit/cli/manifestBarrelClosure.test.ts`). This module answers a `Result`, so it lives beside it.
 */
import { isRecord } from "../../lib/parsers.js";
import { err, ok, type Result } from "../../lib/result.js";
import { type MergeHoldDocument, mergeHoldDocument, parseMergeHolds } from "./mergeHold.js";

/**
 * Decode the hold document STRICTLY: a value that is not a hold document, or that carries any entry no hold verb
 * can decode, is refused rather than read as fewer holds.
 *
 * Strict because every landing verb fails closed on it. Read tolerantly, a damaged entry is a hold that stops
 * refusing — the one failure this mechanism exists to prevent — so a document that cannot be read whole is a
 * document whose holds cannot be ruled out.
 *
 * @param value the parsed document, from the store row or the retired file
 * @returns the document with every hold decoded, or why it is not one
 */
export function decodeMergeHoldDocument({ value }: { value: unknown }): Result<MergeHoldDocument, string> {
  const entries: unknown = isRecord(value) ? value["holds"] : undefined;
  if (!Array.isArray(entries)) {
    return err("it is not a hold document: no `holds` array");
  }
  const holds = parseMergeHolds({ raw: value });
  if (holds.length !== entries.length) {
    return err(
      `it carries an entry no hold verb can decode (${String(entries.length - holds.length)} of ${String(entries.length)})`,
    );
  }
  return ok(mergeHoldDocument({ holds }));
}
