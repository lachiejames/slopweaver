/**
 * The SQL `store search` runs, planned as values so every statement can be read and tested without a database. The
 * same two structural rules as `./sql.ts` hold: an identifier reaches SQL only from a catalog object, and the query,
 * its LIKE pattern and every limit reach it only as bound parameters.
 *
 * Two methods, chosen per table from its catalog alone:
 *
 * - **ranked** — the table carries a `tsvector` column. Every one of them is matched with
 *   `websearch_to_tsquery('english', $1)`, the parser `src/store/predicates.ts` already uses for raw human input, and
 *   the hits come back by `ts_rank`, highest first. Every such column in this schema is generated with
 *   `to_tsvector('english', …)` (`src/store/schema/{memories,board,content,runs}.ts`), so the configurations agree;
 *   the type alone does not prove that for a table someone else adds, which is the stated residue.
 * - **plain** — every other table: a case-insensitive substring of the whole query over each column's text, `%`, `_`
 *   and `\` matched literally, capped and run under a short per-table timeout because nothing indexes it.
 *
 * Neither method searches or selects a `bytea` or `tsvector` column: one is base64 and the other lexemes, so a
 * snippet cut from either would show nothing a reader typed.
 */
import type { CatalogTable } from "./catalog.js";
import {
  LOCATOR_SELECT,
  likeLiteral,
  PREVIEW_WINDOW_CHARACTERS,
  quoteIdentifier,
  type StoreSqlPlan,
  stableOrder,
  textExpression,
  valueSelectOf,
} from "./sql.js";
import type { StoreColumnDefinition, StoreSearchMethod, StoreSearchRequest } from "./types.js";

/** How many hits a ranked table prints; one more is fetched so the group knows whether more follow. */
export const RANKED_HIT_CAP = 10;

/** How many hits a plain table prints; one more is fetched so the group knows whether more follow. */
export const PLAIN_HIT_CAP = 5;

/** The alias a ranked statement's relevance comes back under. */
export const RANK_ALIAS = "k_rank";

/** The text-search configuration every `tsvector` column in this schema is generated with. */
const SEARCH_CONFIG = "english";

/** One table's planned search statement. */
export interface StoreTableSearchPlan {
  readonly table: CatalogTable;
  readonly method: StoreSearchMethod;
  readonly plan: StoreSqlPlan;
  /** How many hits the group prints; the statement fetches one more. */
  readonly cap: number;
}

/** Every table a search reads, in the order it reads them, and the tables in scope it cannot search. */
export interface StoreSearchSchedule {
  readonly plans: readonly StoreTableSearchPlan[];
  /** Plain tables with no column a substring could match: every column binary or `tsvector`, or none at all. */
  readonly unsearchable: readonly CatalogTable[];
}

/** Whether a column is a `tsvector`, from the catalog's own type name. */
function isVector({ table, column }: { table: CatalogTable; column: StoreColumnDefinition }): boolean {
  return table.typeNames.get(column.name) === "tsvector";
}

/** The columns a search matches and a snippet is cut from: every column that is neither binary nor a `tsvector`. */
function textColumnsOf({ table }: { table: CatalogTable }): readonly StoreColumnDefinition[] {
  return table.definition.columns.filter((column) => column.displayKind !== "binary" && !isVector({ column, table }));
}

/** The `tsvector` columns a ranked statement matches. */
function vectorColumnsOf({ table }: { table: CatalogTable }): readonly StoreColumnDefinition[] {
  return table.definition.columns.filter((column) => isVector({ column, table }));
}

/** The `from` clause, the table named by the catalog's own name. */
function fromClause({ table }: { table: CatalogTable }): string {
  return `from public.${quoteIdentifier({ name: table.definition.name })}`;
}

/**
 * Plan one ranked table: every row any of its `tsvector` columns matches, highest `ts_rank` first, then the stable
 * tie-break, one row past the cap.
 *
 * @param table a catalog table carrying at least one `tsvector` column
 * @param query the search as typed, bound as `$1`
 * @returns the plan
 */
export function rankedSearchPlan({ table, query }: { table: CatalogTable; query: string }): StoreSqlPlan {
  const tsquery = `websearch_to_tsquery('${SEARCH_CONFIG}', $1)`;
  const vectors = vectorColumnsOf({ table }).map((column) => quoteIdentifier({ name: column.name }));
  const values = valueSelectOf({ characters: PREVIEW_WINDOW_CHARACTERS, columns: textColumnsOf({ table }) });
  const rank = `greatest(${vectors.map((vector) => `ts_rank(${vector}, ${tsquery})`).join(", ")})::float8 as ${RANK_ALIAS}`;
  const where = vectors.map((vector) => `${vector} @@ ${tsquery}`).join(" or ");
  const order = [`${RANK_ALIAS} desc`, ...stableOrder({ sorted: null, table })];
  return {
    columns: values.columns,
    params: [query, String(RANKED_HIT_CAP + 1)],
    text:
      `select ${[...LOCATOR_SELECT, rank, ...values.list].join(", ")} ${fromClause({ table })}` +
      ` where ${where} order by ${order.join(", ")} limit $2::int8`,
  };
}

/**
 * Plan one plain table: every row whose any text column holds the whole query as a case-insensitive substring, in
 * the stable order, one row past the cap.
 *
 * @param table a catalog table with at least one column {@link textColumnsOf} keeps
 * @param query the search as typed; its LIKE wildcards are escaped and the pattern bound as `$1`
 * @returns the plan
 */
export function plainSearchPlan({ table, query }: { table: CatalogTable; query: string }): StoreSqlPlan {
  const columns = textColumnsOf({ table });
  const values = valueSelectOf({ characters: PREVIEW_WINDOW_CHARACTERS, columns });
  const where = columns.map((column) => `${textExpression({ column })} ilike $1`).join(" or ");
  return {
    columns: values.columns,
    params: [`%${likeLiteral({ value: query })}%`, String(PLAIN_HIT_CAP + 1)],
    text:
      `select ${[...LOCATOR_SELECT, ...values.list].join(", ")} ${fromClause({ table })}` +
      ` where ${where} order by ${stableOrder({ sorted: null, table }).join(", ")} limit $2::int8`,
  };
}

/**
 * The order plain tables are read in: smallest estimate first, so a deadline that stops the search leaves the big
 * tables unread rather than the many small ones; never-estimated tables after every estimated one; then by name.
 */
function plainOrder({ a, b }: { a: CatalogTable; b: CatalogTable }): number {
  const left = a.definition.estimatedRows;
  const right = b.definition.estimatedRows;
  if (left !== right) {
    if (left === null) {
      return 1;
    }
    if (right === null) {
      return -1;
    }
    return left - right;
  }
  return a.definition.name < b.definition.name ? -1 : 1;
}

/**
 * Every statement a search runs, in order: each ranked table in catalog order, then — for scope `all` — each plain
 * table smallest first. A plain table with nothing a substring could match is returned as unsearchable rather than
 * dropped, so the page can say it was not searched.
 *
 * @param catalog the safe catalog, withheld tables already removed
 * @param request the query and the scope
 * @returns the schedule
 */
export function storeSearchSchedule({
  catalog,
  request,
}: {
  catalog: readonly CatalogTable[];
  request: StoreSearchRequest;
}): StoreSearchSchedule {
  const ranked: StoreTableSearchPlan[] = [];
  const plainTables: CatalogTable[] = [];
  const unsearchable: CatalogTable[] = [];
  for (const table of catalog) {
    if (vectorColumnsOf({ table }).length > 0) {
      ranked.push({
        cap: RANKED_HIT_CAP,
        method: "ranked",
        plan: rankedSearchPlan({ query: request.query, table }),
        table,
      });
      continue;
    }
    if (request.scope === "indexed") {
      continue;
    }
    if (textColumnsOf({ table }).length === 0) {
      unsearchable.push(table);
      continue;
    }
    plainTables.push(table);
  }
  const plain = plainTables
    .toSorted((a, b) => plainOrder({ a, b }))
    .map((table): StoreTableSearchPlan => ({
      cap: PLAIN_HIT_CAP,
      method: "plain",
      plan: plainSearchPlan({ query: request.query, table }),
      table,
    }));
  return { plans: [...ranked, ...plain], unsearchable };
}
