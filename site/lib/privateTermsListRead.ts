/**
 * Read the owner's whole current private-words list off this machine's store, for the one open Queue card that asked
 * for it (`../app/api/private-terms/route.ts`). The CLI owns the file (`src/hygiene/privateTerms.ts`); this is the
 * console's read-only half of it.
 *
 * It answers every row in file order as a view with no `source` cell, or one closed reason: a file absent, behind a
 * link, unreadable, or one that would not load in the CLI. A file with one bad row is not drawn at all, because a list
 * missing a row reads as complete. It never follows a link (`./privateTermFileRead.ts`) and never returns or logs
 * the text of anything that failed.
 */
import { consoleHomePaths } from "./consoleHome";
import { privateTermsListOf } from "./privateTermFile";
import { readPrivateTermFileNoFollow } from "./privateTermFileRead";
import type { PrivateTermsListRead } from "./privateTermsList";

/**
 * Read the current list.
 *
 * @param home the state home; the route passes the console's own, a test a throwaway one
 * @returns every row in file order, or the closed reason none is drawn
 */
export function readPrivateTermsList({ home }: { home: string }): PrivateTermsListRead {
  const read = readPrivateTermFileNoFollow({ home, path: consoleHomePaths({ home }).privateTerms });
  if (read.kind !== "read") {
    return { kind: "unavailable", reason: read.kind };
  }
  const items = privateTermsListOf({ text: read.bytes.toString("utf8") });
  if (items === undefined) {
    return { kind: "unavailable", reason: "malformed" };
  }
  // Each view is rebuilt field by field, so nothing the parser might one day carry beside it reaches the answer.
  return {
    items: items.map(({ allowedWhere, caseInsensitive, className, meaning, pattern, termId }) => ({
      allowedWhere,
      caseInsensitive,
      className,
      meaning,
      pattern,
      termId,
    })),
    kind: "read",
  };
}
