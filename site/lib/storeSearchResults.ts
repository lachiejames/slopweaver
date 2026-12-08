/**
 * How the Store page's search panel arranges one search document: the ranked groups shown straight away, the plain
 * groups behind one "show" with a count, and every table in scope that was not searched named, so a partial search
 * never reads as a complete one. Pure: `../components/console/StoreSearch.tsx` draws what this returns.
 */
import type {
  StoreSearchDocument,
  StoreSearchGroup,
  StoreSearchScope,
  StoreSearchUnsearchedWhy,
} from "./storeSearchDocument";

/** What the panel draws for one search document. */
export interface StoreSearchView {
  /** Tables searched through their `tsvector`, best first within each, in the order the verb read them. */
  readonly ranked: readonly StoreSearchGroup[];
  /** Tables matched by plain substring, behind the "show". */
  readonly plain: readonly StoreSearchGroup[];
  /** The line over the plain groups, e.g. `2 hits in 1 table`, or `null` when there are none. */
  readonly plainWords: string | null;
  /** The line naming how much was found and searched. */
  readonly summary: string;
  /** One line per table in scope that was not searched, with why. */
  readonly unsearched: readonly string[];
}

/** A count and its noun, singular for one. */
function counted({ count, noun }: { count: number; noun: string }): string {
  return `${count.toLocaleString("en")} ${noun}${count === 1 ? "" : "s"}`;
}

/** How many hits a set of groups holds. */
function hitsIn({ groups }: { groups: readonly StoreSearchGroup[] }): number {
  return groups.reduce((sum, group) => sum + group.hits.length, 0);
}

/** Each reason a table was not searched, in the panel's words. */
const WHY_WORDS: Readonly<Record<StoreSearchUnsearchedWhy, string>> = {
  "no-text-columns": "no text column to match",
  "not-reached": "not reached before the time limit",
  "timed-out": "timed out",
};

/**
 * Whether a submitted search still answers what the box holds: the same words, exactly, and the same scope. Anything
 * else — an edit, the box's native clear, another scope — means its answer is for a search the box has replaced.
 *
 * @param asked the search last submitted
 * @param query the box's text now
 * @param scope the scope chosen now
 * @returns true while the answer may be drawn
 */
export function searchAnswersBox({
  asked,
  query,
  scope,
}: {
  asked: { readonly query: string; readonly scope: StoreSearchScope };
  query: string;
  scope: StoreSearchScope;
}): boolean {
  return asked.query === query && asked.scope === scope;
}

/**
 * Arrange one search document for the panel.
 *
 * @param document the decoded search document
 * @returns the groups split by method and the lines the panel prints
 */
export function storeSearchView({ document }: { document: StoreSearchDocument }): StoreSearchView {
  const ranked = document.groups.filter((group) => group.method === "ranked");
  const plain = document.groups.filter((group) => group.method === "plain");
  let plainWords: string | null = null;
  if (plain.length > 0) {
    plainWords = `${counted({ count: hitsIn({ groups: plain }), noun: "hit" })} in ${counted({ count: plain.length, noun: "table" })}`;
  }
  const searchedTables = document.searched.ranked + document.searched.plain;
  let summary = `${counted({ count: hitsIn({ groups: document.groups }), noun: "hit" })} in ${counted({ count: document.groups.length, noun: "table" })} · searched ${counted({ count: searchedTables, noun: "table" })}`;
  if (document.groups.length === 0) {
    summary = `No hits · searched ${counted({ count: searchedTables, noun: "table" })}`;
  }
  return {
    plain,
    plainWords,
    ranked,
    summary,
    unsearched: document.unsearched.map((table) => `${table.table}: ${WHY_WORDS[table.why]}`),
  };
}
