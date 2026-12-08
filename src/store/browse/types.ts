/**
 * The documents the four read-only store browsing verbs print — `store tables`, `store rows`, `store row` and
 * `store search` — and the requests they take. The console's Store page decodes exactly these shapes
 * (`site/lib/storeDocuments.ts`), so a change here is a change to that page's wire.
 *
 * Every identifier travels as a TOKEN as well as a name: the UTF-8 bytes of the catalog name in lowercase hex.
 * A token is opaque to the page and safe in an argv whatever the name holds (a space, a quote, a leading dash),
 * and a token is never trusted: the verb decodes it and looks the name up in the live catalog before a single
 * identifier is quoted into SQL.
 */

/** How a column's values are drawn: picked from the catalog type, never guessed from a value. */
export type StoreDisplayKind = "binary" | "boolean" | "json" | "number" | "temporal" | "text";

/** One column of one table, as the catalog describes it. */
export interface StoreColumnDefinition {
  readonly name: string;
  readonly token: string;
  /** The column's position in the table, 1-based, as the catalog numbers it. */
  readonly ordinal: number;
  /** `pg_catalog.format_type`'s spelling, e.g. `timestamp with time zone`. */
  readonly formattedType: string;
  readonly nullable: boolean;
  readonly generated: boolean;
  readonly identity: boolean;
  /** Where the column sits in the primary key, 1-based, or `null` when it is not part of it. */
  readonly primaryKeyPosition: number | null;
  readonly displayKind: StoreDisplayKind;
}

/** One table in the public schema, with its columns and the planner's row estimate. */
export interface StoreTableDefinition {
  readonly name: string;
  readonly token: string;
  /** An ESTIMATE from the planner and the statistics collector (`estimatedRowsOf`); `null` when neither has one. */
  readonly estimatedRows: number | null;
  readonly columns: readonly StoreColumnDefinition[];
  /** The primary key's column names in key order; empty when the table has none. */
  readonly primaryKey: readonly string[];
}

/** What `store tables --json` prints. */
export interface StoreTablesDocument {
  readonly observedAtIso: string;
  readonly schema: "public";
  readonly tables: readonly StoreTableDefinition[];
  /**
   * How many tables were left out because a name, key or column type in their definition would be masked. A count
   * only, never which: a table listed here is one `store rows` and `store row` refuse as `TABLE_UNKNOWN`.
   */
  readonly withheldTables: number;
}

/** One cell: SQL NULL, a value withheld by the credential mask, or the value as text. */
export type StoreCell =
  | { readonly kind: "null" }
  | { readonly kind: "withheld"; readonly why: string }
  | {
      readonly kind: "value";
      /** The value as Postgres renders it as text (bytea as base64), credentials masked, cut when `truncated`. */
      readonly text: string;
      readonly truncated: boolean;
      /** The stored value's full length in characters, before the cut. */
      readonly characters: number;
    };

/**
 * How a row is found again for the row panel: by its physical position (`tableoid`, `ctid`) and the transaction that
 * wrote it (`xmin`), never by a value it holds, so a locator carries nothing the credential mask would have hidden.
 * A row updated since its page was read is refused as gone rather than shown in its new form.
 */
type StoreRowLocatorStability = "ctid-xmin";

/** One row of a page: its cells by column name, and the opaque locator `store row` reopens it by. */
export interface StoreRowPreview {
  /** Lowercase hex of the row's versioned locator JSON. */
  readonly locator: string;
  readonly cells: Readonly<Record<string, StoreCell>>;
}

/** The filter operators a page may ask for; `contains` is a case-insensitive substring over the value as text. */
type StoreFilterOperator = "eq" | "contains" | "is-null" | "not-null";

/** The direction a page is sorted in. */
export type StoreSortDirection = "asc" | "desc";

/** What `store rows --json` prints. */
export interface StoreRowsDocument {
  readonly observedAtIso: string;
  readonly table: string;
  readonly page: number;
  readonly pageSize: number;
  readonly hasPrevious: boolean;
  readonly hasNext: boolean;
  readonly sort: { readonly column: string | null; readonly direction: StoreSortDirection };
  readonly filter: null | {
    readonly column: string;
    readonly operator: StoreFilterOperator;
    /** The value filtered on; absent for `is-null` and `not-null`. */
    readonly value: string | null;
  };
  readonly locatorStability: StoreRowLocatorStability;
  readonly columns: readonly StoreColumnDefinition[];
  readonly rows: readonly StoreRowPreview[];
}

/** What `store row --json` prints: every column of one row, each cut only past a large bound. */
export interface StoreRowDocument {
  readonly observedAtIso: string;
  readonly table: string;
  readonly locator: string;
  readonly locatorStability: StoreRowLocatorStability;
  readonly columns: readonly StoreColumnDefinition[];
  readonly cells: Readonly<Record<string, StoreCell>>;
}

/** One filter a `store rows` request carries, its column still a NAME the catalog has not yet confirmed. */
export type StoreRowsFilterRequest =
  | { readonly column: string; readonly operator: "eq" | "contains"; readonly value: string }
  | { readonly column: string; readonly operator: "is-null" | "not-null" };

/** What `store rows` was asked for, every identifier still a name the catalog has not yet confirmed. */
export interface StoreRowsRequest {
  readonly table: string;
  readonly sort: { readonly column: string; readonly direction: StoreSortDirection } | null;
  readonly filter: StoreRowsFilterRequest | null;
  readonly page: number;
  readonly pageSize: number;
}

/** Which tables a search reads: every table, or only those carrying a `tsvector` column. */
export type StoreSearchScope = "all" | "indexed";

/**
 * How a table was searched: `ranked` over its `tsvector` column(s) with `websearch_to_tsquery('english', …)`, or
 * `plain`, a capped, case-insensitive substring match over every text-renderable column, slower.
 */
export type StoreSearchMethod = "ranked" | "plain";

/** What `store search` was asked for. */
export interface StoreSearchRequest {
  readonly query: string;
  readonly scope: StoreSearchScope;
}

/** Where a hit matched, as masked text cut around the match: `match` is empty when no literal match was found. */
export interface StoreSearchSnippet {
  readonly column: string;
  readonly before: string;
  readonly match: string;
  readonly after: string;
}

/** One row a search found: the locator `store row` reopens it by, its rank when ranked, and where it matched. */
export interface StoreSearchHit {
  readonly locator: string;
  /** `ts_rank` for a ranked table, `null` for a plain one. */
  readonly rank: number | null;
  /** `null` when every column the snippet could come from is NULL or withheld by the mask. */
  readonly snippet: StoreSearchSnippet | null;
}

/** One table's hits; only a table with at least one hit is a group. */
export interface StoreSearchGroup {
  readonly table: string;
  readonly token: string;
  readonly method: StoreSearchMethod;
  readonly hits: readonly StoreSearchHit[];
  /** True when the table holds more matches than the cap printed. */
  readonly more: boolean;
}

/** Why a table in scope was not searched: its statement timed out, time ran out first, or it has no text to match. */
type StoreSearchUnsearchedWhy = "timed-out" | "not-reached" | "no-text-columns";

/** A table in scope that was not searched, named so a partial search never reads as a complete one. */
export interface StoreSearchUnsearched {
  readonly table: string;
  readonly token: string;
  readonly method: StoreSearchMethod;
  readonly why: StoreSearchUnsearchedWhy;
}

/** What `store search --json` prints. The query is never echoed. */
export interface StoreSearchDocument {
  readonly observedAtIso: string;
  readonly scope: StoreSearchScope;
  readonly groups: readonly StoreSearchGroup[];
  readonly unsearched: readonly StoreSearchUnsearched[];
  /** Tables whose statement completed, zero-hit ones included, by method. */
  readonly searched: { readonly ranked: number; readonly plain: number };
}

/** A decoded row locator, its table name not yet confirmed against the catalog. */
export interface StoreRowLocator {
  readonly kind: "ctid-xmin";
  readonly table: string;
  /** The partition or table the row physically lives in, as Postgres prints `tableoid`. */
  readonly tableoid: string;
  readonly ctid: string;
  readonly xmin: string;
}
