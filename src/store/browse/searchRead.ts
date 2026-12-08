/**
 * The effectful half of `store search`: the same read-only transaction, catalog and credential mask as the other
 * browsing verbs (`./read.ts`), with each table's statement run inside its own SAVEPOINT under its own timeout, so one
 * slow table is reported `timed-out` and every later table still searches.
 *
 * **The client risk, and how it is held.** postgres.js 3.4.9 has a reported case where a caught timeout inside a
 * savepoint leaves the transaction aborted while `begin()` still resolves. So after every caught timeout this runs a
 * sentinel `select 1`: on an aborted transaction it throws, and the whole search refuses rather than printing a partial
 * success. `src/__tests__/subprocess/store/storeSearch.test.ts` proves the recovered path on real Postgres.
 */
import { err, ok, type Result } from "../../lib/result.js";
import { type StoreBrowseError, StoreBrowseErrors } from "./errors.js";
import {
  catalogIn,
  cellsOf,
  isTimeout,
  locatorOf,
  type ReadTransaction,
  statementTimeoutSql,
  withReadOnlyStore,
} from "./read.js";
import { RANK_ALIAS, type StoreTableSearchPlan, storeSearchSchedule } from "./searchSql.js";
import { storeSearchSnippet } from "./snippet.js";
import { PREVIEW_WINDOW_CHARACTERS, type StoreSqlPlan } from "./sql.js";
import type {
  StoreSearchDocument,
  StoreSearchGroup,
  StoreSearchHit,
  StoreSearchRequest,
  StoreSearchUnsearched,
} from "./types.js";

/**
 * The whole search's budget, from before the connection opens to the document printed: inside the console's 15-second
 * kill (`site/lib/storeReadVerbs.ts`), with room left for the process to start and exit.
 */
const STORE_SEARCH_WALL_BUDGET_MS = 11_000;

/** How long connecting, and closing, may each take for a search: apart from the statement budget. */
const STORE_SEARCH_CONNECT_MS = 2000;

/** How long one table's statement may run, by method: an indexed match is quick, a plain scan is cut short. */
const STORE_SEARCH_STATEMENT_MS = { plain: 400, ranked: 1500 } as const;

/** What a search keeps back from its wall budget for the commit, the close and printing the document. */
const STORE_SEARCH_RESERVE_MS = 1000;

/** The least time worth starting a table's statement with; less than this and the table is `not-reached`. */
const STORE_SEARCH_MIN_STATEMENT_MS = 50;

/** One result row, as the driver returned it. */
type SearchRow = Readonly<Record<string, unknown>>;

/** One table's statement, run inside its own savepoint under its own timeout: its rows, or that it timed out. */
async function searchStatement({
  tx,
  plan,
  statementMs,
}: {
  tx: ReadTransaction;
  plan: StoreSqlPlan;
  statementMs: number;
}): Promise<{ readonly kind: "rows"; readonly rows: readonly SearchRow[] } | { readonly kind: "timed-out" }> {
  try {
    const rows = await tx.savepoint(async (savepoint) => {
      await savepoint.unsafe(statementTimeoutSql({ budgetMs: statementMs }));
      const fetched: readonly SearchRow[] = await savepoint.unsafe(plan.text, [...plan.params]);
      return fetched;
    });
    return { kind: "rows", rows };
  } catch (cause: unknown) {
    if (!isTimeout({ cause })) {
      throw cause;
    }
  }
  // The savepoint was rolled back. Prove the outer transaction is live before trusting anything after it.
  await tx.unsafe("select 1");
  return { kind: "timed-out" };
}

/** One table's hits from its fetched rows: locator, rank and a snippet cut from the masked cells, at most the cap. */
function hitsOf({
  scheduled,
  rows,
  denylist,
  query,
}: {
  scheduled: StoreTableSearchPlan;
  rows: readonly SearchRow[];
  denylist: readonly string[];
  query: string;
}): Result<readonly StoreSearchHit[], StoreBrowseError> {
  const hits: StoreSearchHit[] = [];
  const columns = scheduled.plan.columns.map((column) => column.name);
  for (const row of rows.slice(0, scheduled.cap)) {
    const locator = locatorOf({ row, table: scheduled.table.definition.name });
    if (locator.isErr()) {
      return err(locator.error);
    }
    let rank: number | null = null;
    if (scheduled.method === "ranked") {
      const raw = row[RANK_ALIAS];
      if (typeof raw !== "number" || !Number.isFinite(raw)) {
        return err(StoreBrowseErrors.queryFailed({ cause: new Error("a ranked row came back without a finite rank") }));
      }
      rank = raw;
    }
    const cells = cellsOf({ denylist, plan: scheduled.plan, row, showCharacters: PREVIEW_WINDOW_CHARACTERS });
    if (cells.isErr()) {
      return err(cells.error);
    }
    hits.push({
      locator: locator.value,
      rank,
      snippet: storeSearchSnippet({ cells: cells.value, columns, fallback: "first-nonempty", query }),
    });
  }
  return ok(hits);
}

/** Run every scheduled table in order inside one transaction, against the wall deadline, and assemble the document. */
async function searchAll({
  tx,
  denylist,
  request,
  deadline,
  statementMs,
  clock,
}: {
  tx: ReadTransaction;
  denylist: readonly string[];
  request: StoreSearchRequest;
  deadline: number;
  statementMs: { readonly ranked: number; readonly plain: number };
  clock: () => number;
}): Promise<Result<StoreSearchDocument, StoreBrowseError>> {
  const catalog = await catalogIn({ denylist, tx });
  if (catalog.isErr()) {
    return err(catalog.error);
  }
  const schedule = storeSearchSchedule({ catalog: catalog.value.catalog, request });
  const groups: StoreSearchGroup[] = [];
  const unsearched: StoreSearchUnsearched[] = schedule.unsearchable.map((table) => ({
    method: "plain",
    table: table.definition.name,
    token: table.definition.token,
    why: "no-text-columns",
  }));
  const searched = { plain: 0, ranked: 0 };
  for (const scheduled of schedule.plans) {
    const named = {
      method: scheduled.method,
      table: scheduled.table.definition.name,
      token: scheduled.table.definition.token,
    };
    const remaining = deadline - clock();
    if (remaining < STORE_SEARCH_MIN_STATEMENT_MS) {
      unsearched.push({ ...named, why: "not-reached" });
      continue;
    }
    const statement = Math.min(statementMs[scheduled.method], remaining);
    const ran = await searchStatement({ plan: scheduled.plan, statementMs: statement, tx });
    if (ran.kind === "timed-out") {
      unsearched.push({ ...named, why: "timed-out" });
      continue;
    }
    searched[scheduled.method] += 1;
    const hits = hitsOf({ denylist, query: request.query, rows: ran.rows, scheduled });
    if (hits.isErr()) {
      return err(hits.error);
    }
    if (hits.value.length > 0) {
      groups.push({ ...named, hits: hits.value, more: ran.rows.length > scheduled.cap });
    }
  }
  return ok({ groups, observedAtIso: new Date().toISOString(), scope: request.scope, searched, unsearched });
}

/**
 * Search every table in the store's public schema for one query: tables carrying a `tsvector` column by
 * `websearch_to_tsquery`, ranked; with scope `all`, every other table by a capped, case-insensitive substring, smallest
 * table first. Past the wall budget, the tables left are `not-reached`. Every value is masked before a snippet is cut
 * from it, and the query is never echoed.
 *
 * @param home the Slopweaver home whose store selection and denylist are read
 * @param request the query and the scope
 * @param budgetMs the wall budget, from before the connection to the document
 * @param statementMs each method's per-table statement timeout
 * @param clock milliseconds since an epoch, read for the wall budget
 * @returns the search document, or why the store could not be searched
 */
export async function readStoreSearch({
  home,
  request,
  budgetMs = STORE_SEARCH_WALL_BUDGET_MS,
  statementMs = STORE_SEARCH_STATEMENT_MS,
  clock = Date.now,
}: {
  home?: string;
  request: StoreSearchRequest;
  budgetMs?: number;
  statementMs?: { readonly ranked: number; readonly plain: number };
  clock?: () => number;
}): Promise<Result<StoreSearchDocument, StoreBrowseError>> {
  const deadline = clock() + budgetMs - STORE_SEARCH_RESERVE_MS;
  return withReadOnlyStore({
    body: async ({ tx, denylist }) => searchAll({ clock, deadline, denylist, request, statementMs, tx }),
    budgetMs,
    connectMs: STORE_SEARCH_CONNECT_MS,
    home,
  });
}
