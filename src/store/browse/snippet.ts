/**
 * Where a search hit matched, cut from the row's cells AFTER the credential mask — never from the raw driver row, so a
 * snippet can show nothing a cell would have hidden. Pure: `./read.ts` passes the cells `storeCellOf` already masked.
 *
 * `ts_headline` is deliberately not used: it would build display text inside SQL, before the mask, and be a second
 * snippet policy beside this one.
 */
import type { StoreCell, StoreSearchSnippet } from "./types.js";

/** Roughly how many characters a snippet shows in all, the match included. */
export const SNIPPET_CHARACTERS = 160;

/** The mark a snippet carries where it cut text away on either side. */
const ELLIPSIS = "…";

/** What a hit with no literal match falls back to: nothing, or the start of its first non-empty cell. */
export type SnippetFallback = "none" | "first-nonempty";

/** A regular expression that matches `text` literally, ignoring case. */
function literalPattern({ text }: { text: string }): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
}

/**
 * The needles a snippet looks for, best first: the whole query, then each positive word of it. `websearch_to_tsquery`
 * reads `or` as an operator, a leading `-` as a negation and quotes as a phrase, so none of those is a word a matching
 * row is known to hold.
 *
 * @param query the search as typed
 * @returns the distinct needles, the whole query first
 */
export function snippetNeedles({ query }: { query: string }): readonly string[] {
  const whole = query.trim();
  const words = whole
    .split(/\s+/u)
    .map((word) => word.replace(/^"+|"+$/gu, ""))
    .filter((word) => word.length > 0 && word.toLowerCase() !== "or" && !word.startsWith("-"));
  return [...new Set([whole, ...words].filter((needle) => needle.length > 0))];
}

/** The last `count` characters of `text`, marked as cut when anything was left out. */
function tail({ text, count }: { text: string; count: number }): string {
  const points = Array.from(text);
  if (points.length <= count) {
    return text;
  }
  return `${ELLIPSIS}${points.slice(points.length - count).join("")}`;
}

/** The first `count` characters of `text`, marked as cut when anything was left out or the cell itself was cut. */
function head({ text, count, cut }: { text: string; count: number; cut: boolean }): string {
  const points = Array.from(text);
  if (points.length <= count) {
    return cut ? `${text}${ELLIPSIS}` : text;
  }
  return `${points.slice(0, count).join("")}${ELLIPSIS}`;
}

/** The cells a snippet may come from, in catalog order: values only, never a NULL or a withheld cell. */
function valueCells({
  cells,
  columns,
}: {
  cells: Readonly<Record<string, StoreCell>>;
  columns: readonly string[];
}): readonly { readonly column: string; readonly text: string; readonly truncated: boolean }[] {
  const out: { column: string; text: string; truncated: boolean }[] = [];
  for (const column of columns) {
    const cell = cells[column];
    if (cell?.kind === "value") {
      out.push({ column, text: cell.text, truncated: cell.truncated });
    }
  }
  return out;
}

/**
 * The snippet one hit shows: the first column, in catalog order, holding the whole query, else the first holding any
 * positive word of it, cut to about {@link SNIPPET_CHARACTERS} characters around the match and marked `…` where text
 * was left out. With `first-nonempty`, a hit no needle matches literally — a ranked hit matched only through stemming —
 * shows the start of its first non-empty cell with an empty `match`.
 *
 * @param cells the hit's cells, already through the credential mask
 * @param columns the column names to look in, in catalog order
 * @param query the search as typed
 * @param fallback what a hit with no literal match shows
 * @returns the snippet, or `null` when no cell can supply one
 */
export function storeSearchSnippet({
  cells,
  columns,
  query,
  fallback,
}: {
  cells: Readonly<Record<string, StoreCell>>;
  columns: readonly string[];
  query: string;
  fallback: SnippetFallback;
}): StoreSearchSnippet | null {
  const candidates = valueCells({ cells, columns });
  for (const needle of snippetNeedles({ query })) {
    const pattern = literalPattern({ text: needle });
    for (const candidate of candidates) {
      const found = pattern.exec(candidate.text);
      if (found === null) {
        continue;
      }
      const match = found[0];
      const side = Math.max(0, Math.floor((SNIPPET_CHARACTERS - Array.from(match).length) / 2));
      return {
        after: head({ count: side, cut: candidate.truncated, text: candidate.text.slice(found.index + match.length) }),
        before: tail({ count: side, text: candidate.text.slice(0, found.index) }),
        column: candidate.column,
        match,
      };
    }
  }
  if (fallback === "none") {
    return null;
  }
  const first = candidates.find((candidate) => candidate.text.trim().length > 0);
  if (first === undefined) {
    return null;
  }
  return {
    after: head({ count: SNIPPET_CHARACTERS, cut: first.truncated, text: first.text }),
    before: "",
    column: first.column,
    match: "",
  };
}
