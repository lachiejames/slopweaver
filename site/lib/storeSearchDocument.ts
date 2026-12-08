/**
 * The search document the Store page reads — what `store search` prints with `--json` — decoded strictly from
 * `unknown`, on the same terms as `./storeDocuments.ts`: a field absent or of the wrong type fails the whole document
 * with a sentence naming it, never a stand-in. The shapes restate `src/store/browse/types.ts`;
 * `site/__tests__/unit/storeDocuments.test.ts` holds the two to one shape.
 */
import { err, ok, type Result } from "neverthrow";

import { type Bag, isBag } from "./bag";
import { flag, list, locator, object, observedAt, oneOf, text, token, whole, wrong } from "./storeDocumentParts";

/** Which tables a search reads: every table, or only those carrying a `tsvector` column. */
export type StoreSearchScope = "all" | "indexed";

/** How a table was searched: ranked over its `tsvector`, or a plain substring match, slower and capped. */
type StoreSearchMethod = "ranked" | "plain";

/** Where a hit matched, as masked text cut around the match; `match` is empty when there was no literal match. */
interface StoreSearchSnippet {
  readonly column: string;
  readonly before: string;
  readonly match: string;
  readonly after: string;
}

/** One row a search found. */
interface StoreSearchHit {
  readonly locator: string;
  /** `ts_rank` for a ranked table, `null` for a plain one. */
  readonly rank: number | null;
  readonly snippet: StoreSearchSnippet | null;
}

/** One table's hits. */
export interface StoreSearchGroup {
  readonly table: string;
  readonly token: string;
  readonly method: StoreSearchMethod;
  readonly hits: readonly StoreSearchHit[];
  readonly more: boolean;
}

/** Why a table in scope was not searched. */
export type StoreSearchUnsearchedWhy = "timed-out" | "not-reached" | "no-text-columns";

/** A table in scope that was not searched. */
interface StoreSearchUnsearched {
  readonly table: string;
  readonly token: string;
  readonly method: StoreSearchMethod;
  readonly why: StoreSearchUnsearchedWhy;
}

/** What `store search --json` prints. */
export interface StoreSearchDocument {
  readonly observedAtIso: string;
  readonly scope: StoreSearchScope;
  readonly groups: readonly StoreSearchGroup[];
  readonly unsearched: readonly StoreSearchUnsearched[];
  readonly searched: { readonly ranked: number; readonly plain: number };
}

/** Every search scope. */
const SCOPES: readonly StoreSearchScope[] = ["all", "indexed"];

/** Every search method. */
const METHODS: readonly StoreSearchMethod[] = ["ranked", "plain"];

/** Every reason a table was not searched. */
const UNSEARCHED_WHYS: readonly StoreSearchUnsearchedWhy[] = ["timed-out", "not-reached", "no-text-columns"];

/**
 * A hit's snippet: `null`, or a column and the three parts.
 *
 * @returns the snippet, or the refusal naming its first wrong field
 */
function decodeSnippet({ bag, at }: { bag: Bag; at: string }): Result<StoreSearchSnippet | null, string> {
  const snippet = bag["snippet"];
  if (snippet === null) {
    return ok(null);
  }
  const where = `${at}.snippet`;
  return object({ at: where, value: snippet }).andThen((parts) =>
    text({ at: where, bag: parts, key: "column" }).andThen((column) =>
      text({ at: where, bag: parts, key: "before" }).andThen((before) =>
        text({ at: where, bag: parts, key: "match" }).andThen((match) =>
          text({ at: where, bag: parts, key: "after" }).map((after): StoreSearchSnippet | null => ({
            after,
            before,
            column,
            match,
          })),
        ),
      ),
    ),
  );
}

/**
 * One hit of a group searched by `method`: a ranked hit carries a finite rank from zero, a plain one `null`.
 *
 * @returns the hit, or the refusal naming its first wrong field
 */
function decodeHit({
  value,
  at,
  method,
}: {
  value: unknown;
  at: string;
  method: StoreSearchMethod;
}): Result<StoreSearchHit, string> {
  return object({ at, value }).andThen((bag) => {
    const rank = bag["rank"];
    if (method === "plain" && rank !== null) {
      return err(wrong({ at: `${at}.rank`, what: "null, as a plain match has no rank" }));
    }
    if (method === "ranked" && (typeof rank !== "number" || !Number.isFinite(rank) || rank < 0)) {
      return err(wrong({ at: `${at}.rank`, what: "a rank from 0, as a ranked match carries one" }));
    }
    let shownRank: number | null = null;
    if (typeof rank === "number") {
      shownRank = rank;
    }
    return locator({ at, bag, key: "locator" }).andThen((hitLocator) =>
      decodeSnippet({ at, bag }).map((snippet): StoreSearchHit => ({ locator: hitLocator, rank: shownRank, snippet })),
    );
  });
}

/**
 * One table's hits.
 *
 * @returns the group, or the refusal naming its first wrong field
 */
function decodeGroup({ value, at }: { value: unknown; at: string }): Result<StoreSearchGroup, string> {
  return object({ at, value }).andThen((bag) =>
    text({ at, bag, key: "table" }).andThen((table) =>
      token({ at, bag, key: "token" }).andThen((tableToken) =>
        oneOf({ at, bag, key: "method", words: METHODS }).andThen((method) =>
          flag({ at, bag, key: "more" }).andThen((more) =>
            list({
              at,
              bag,
              key: "hits",
              read: ({ value: hit, at: hitAt }) => decodeHit({ at: hitAt, method, value: hit }),
            }).map((hits): StoreSearchGroup => ({ hits, method, more, table, token: tableToken })),
          ),
        ),
      ),
    ),
  );
}

/**
 * One table in scope that was not searched.
 *
 * @returns the entry, or the refusal naming its first wrong field
 */
function decodeUnsearched({ value, at }: { value: unknown; at: string }): Result<StoreSearchUnsearched, string> {
  return object({ at, value }).andThen((bag) =>
    text({ at, bag, key: "table" }).andThen((table) =>
      token({ at, bag, key: "token" }).andThen((tableToken) =>
        oneOf({ at, bag, key: "method", words: METHODS }).andThen((method) =>
          oneOf({ at, bag, key: "why", words: UNSEARCHED_WHYS }).map((why): StoreSearchUnsearched => ({
            method,
            table,
            token: tableToken,
            why,
          })),
        ),
      ),
    ),
  );
}

/**
 * Decode what `store search --json` printed.
 *
 * @param value the parsed document
 * @returns the document, or the sentence naming its first wrong field
 */
export function decodeStoreSearch({ value }: { value: unknown }): Result<StoreSearchDocument, string> {
  const at = "the search document";
  return object({ at, value }).andThen((bag) => {
    const searched = bag["searched"];
    if (!isBag(searched)) {
      return err(wrong({ at: `${at}.searched`, what: "an object of counts" }));
    }
    return observedAt({ at, bag }).andThen((observedAtIso) =>
      oneOf({ at, bag, key: "scope", words: SCOPES }).andThen((scope) =>
        whole({ at: `${at}.searched`, bag: searched, key: "ranked", min: 0 }).andThen((ranked) =>
          whole({ at: `${at}.searched`, bag: searched, key: "plain", min: 0 }).andThen((plain) =>
            list({ at, bag, key: "groups", read: decodeGroup }).andThen((groups) =>
              list({ at, bag, key: "unsearched", read: decodeUnsearched }).map((unsearched): StoreSearchDocument => ({
                groups,
                observedAtIso,
                scope,
                searched: { plain, ranked },
                unsearched,
              })),
            ),
          ),
        ),
      ),
    );
  });
}
