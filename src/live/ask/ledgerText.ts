/**
 * A ledger read back as the text the file it replaced would have held, assembled from pages — so a parser written over
 * a JSONL log's text (`parseAskLifecycleLog`, `parseIgnoredAsksLog`, …) keeps working unchanged over the store's rows.
 */
import { err, ok, type Result } from "#lib/result.js";

import { forEachLedgerPage, type LedgerOperations, ledgerLineText } from "../../store/ledgerRegister.js";

/** Lines per page: one round trip per this many lines, never the whole ledger in one query. */
const PAGE_LINES = 1000;

/** What a stored line that is not UTF-8 reads as: a line no parser accepts, so it is counted unreadable as before. */
export const UNDECODABLE_LINE_TEXT = "�";

/**
 * Every line of a ledger (or one stream) in `seq` order, as one newline-terminated text.
 *
 * @param ledger the ledger's operations
 * @param home the state home whose store is read
 * @param stream one stream, or undefined for every stream
 * @returns the text, `""` for an empty ledger, or the ledger's refusal
 */
export async function readLedgerText<Failure>({
  ledger,
  home,
  stream,
}: {
  ledger: LedgerOperations<Failure>;
  home: string;
  stream?: string | undefined;
}): Promise<Result<string, Failure>> {
  const lines: string[] = [];
  const visited = await forEachLedgerPage({
    home,
    ledger,
    pageSize: PAGE_LINES,
    stream,
    visit: (page) => {
      for (const stored of page) {
        const text = ledgerLineText({ line: stored.line });
        if (text === undefined) {
          lines.push(UNDECODABLE_LINE_TEXT);
        } else {
          lines.push(text);
        }
      }
    },
  });
  if (visited.isErr()) {
    return err(visited.error);
  }
  return ok(lines.map((line) => `${line}\n`).join(""));
}
