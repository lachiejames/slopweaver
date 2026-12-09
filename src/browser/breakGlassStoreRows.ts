/**
 * The production edges of the browser break-glass grants: the `browser_break_glass_grant` statements, the read of
 * the retired `ledgers/browser-break-glass.jsonl` its one-time import consults, and the factory a composition root
 * calls. `./breakGlassPort.ts` owns every decision; this module only speaks SQL and reads one file.
 *
 * Every connection comes from `connectStore` — the checked entrance that refuses a missing selection, a remote host
 * and a stale database — and every failure becomes `BROWSER_BREAK_GLASS_STORE_UNAVAILABLE`, never an empty set of
 * grants. Only a composition root calls {@link browserBreakGlassPort}: `SLOPWEAVER_STORE_URL` overrides the home's
 * own selection, so a test that forgot to inject a port could otherwise reach a real store.
 */
import { asc, count, eq, sql } from "drizzle-orm";

import { unsetFieldAsNull } from "#lib/absent.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import { readJsonlLines } from "../corpus/corpusStore.js";
import { stateHomePaths } from "../stateHome.js";
import { connectStore, type StoreClient, type StoreWriter } from "../store/client.js";
import { type ImportSource, storeStep } from "../store/registerImport.js";
import { importOnceRowsOver } from "../store/registerImportRows.js";
import { browserBreakGlassGrantTable } from "../store/schema/browserBreakGlass.js";
import { type BrowserBreakGlassGrant, parseBrowserBreakGlassLine } from "./breakGlass.js";
import { type BrowserBreakGlassError, BrowserBreakGlassErrors } from "./breakGlassErrors.js";
import {
  type BrowserBreakGlassImportEntry,
  type BrowserBreakGlassPort,
  type BrowserBreakGlassRows,
  type BrowserBreakGlassSeams,
  storeBrowserBreakGlassPort,
} from "./breakGlassPort.js";

/** Rows per import statement: six bound parameters each, well under Postgres's 65,535 per statement. */
const IMPORT_CHUNK_ROWS = 1000;

/** The columns every session read returns. */
const RETURNED = {
  expiresAtIso: browserBreakGlassGrantTable.expiresAtIso,
  issuedAtIso: browserBreakGlassGrantTable.issuedAtIso,
  page: browserBreakGlassGrantTable.page,
  reason: browserBreakGlassGrantTable.reason,
  sequence: browserBreakGlassGrantTable.seq,
  sessionId: browserBreakGlassGrantTable.sessionId,
};

/**
 * One grant's columns as an insert takes them.
 *
 * @param grant the grant
 * @returns the grant columns, `page` null on a session-wide grant
 */
function grantValues({ grant }: { grant: BrowserBreakGlassGrant }): typeof browserBreakGlassGrantTable.$inferInsert {
  return {
    expiresAtIso: grant.expiresAtIso,
    issuedAtIso: grant.issuedAtIso,
    page: unsetFieldAsNull({ key: "page", record: grant }),
    reason: grant.reason,
    sessionId: grant.sessionId,
  };
}

/**
 * Insert the legacy journal's entries in line order, inside the import's transaction: a grant whole, a line that
 * would not decode as a placeholder carrying only its line number.
 *
 * @param tx the import's transaction
 * @param records the journal's entries, in line order
 */
async function insertImported({
  tx,
  records,
}: {
  tx: StoreWriter;
  records: readonly BrowserBreakGlassImportEntry[];
}): Promise<void> {
  const rows = records.map((entry) => {
    if (entry.grant === null) {
      return { importLine: entry.line };
    }
    return { ...grantValues({ grant: entry.grant }), importLine: entry.line };
  });
  // Chunked, in order, inside the import's one transaction: one statement over a whole journal would pass Postgres's
  // 65,535 bind parameters at about 10,900 lines and refuse the import. Each multi-row insert takes `seq` in VALUES
  // order, and the chunks run one after another, so the journal's order is the table's.
  for (let start = 0; start < rows.length; start += IMPORT_CHUNK_ROWS) {
    await tx.insert(browserBreakGlassGrantTable).values(rows.slice(start, start + IMPORT_CHUNK_ROWS));
  }
}

/**
 * Insert one grant and count the session's grants, in one transaction.
 *
 * @param client the open store connection
 * @param grant the grant
 * @returns its sequence and the session's count, both as committed
 */
async function recordGrant({
  client,
  grant,
}: {
  client: StoreClient;
  grant: BrowserBreakGlassGrant;
}): Promise<{ readonly sequence: number; readonly takenBySession: number }> {
  return client.db.transaction(async (tx) => {
    // One session's records serialise on a transaction-scoped lock: without it two concurrent takes each count only
    // their own insert beside the committed rows and both report the same number (measured by the integration file).
    // A hash collision between two sessions only makes them wait on each other.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`browser-break-glass:${grant.sessionId}`}))`);
    const inserted = await tx
      .insert(browserBreakGlassGrantTable)
      .values(grantValues({ grant }))
      .returning({ sequence: browserBreakGlassGrantTable.seq });
    const counted = await tx
      .select({ taken: count() })
      .from(browserBreakGlassGrantTable)
      .where(eq(browserBreakGlassGrantTable.sessionId, grant.sessionId));
    // An insert that returns no row, or a count that returns none, is a driver fault: thrown, so the transaction
    // rolls back rather than committing a grant whose receipt cannot be told.
    const sequence = inserted[0]?.sequence;
    const taken = counted[0]?.taken;
    if (sequence === undefined || taken === undefined) {
      throw new Error("the insert or the count returned no row");
    }
    return { sequence, takenBySession: taken };
  });
}

/**
 * The row operations over one open client.
 *
 * @param client the open store connection
 * @returns the operations, and the close the caller owns
 */
function browserBreakGlassRowsOver({ client }: { client: StoreClient }): BrowserBreakGlassRows {
  return {
    ...importOnceRowsOver<BrowserBreakGlassImportEntry>({
      client,
      insertRecords: insertImported,
      register: "browser-break-glass",
      table: browserBreakGlassGrantTable,
    }),
    close: () => client.close(),
    readForSession: ({ sessionId }) =>
      storeStep({
        doing: "read this session's browser break-glass grants",
        statement: () =>
          client.db
            .select(RETURNED)
            .from(browserBreakGlassGrantTable)
            .where(eq(browserBreakGlassGrantTable.sessionId, sessionId))
            .orderBy(asc(browserBreakGlassGrantTable.seq)),
      }),
    record: ({ grant }) =>
      storeStep({ doing: "record a browser break-glass grant", statement: () => recordGrant({ client, grant }) }),
  };
}

/**
 * Open the store a home selects, as the grants' row operations.
 *
 * @param home the Slopweaver home whose store selection is read
 * @returns the row operations, or the store's own refusal
 */
async function connectBrowserBreakGlassRows({
  home,
}: {
  home: string;
}): Promise<Result<BrowserBreakGlassRows, BrowserBreakGlassError>> {
  const client = await connectStore({ home });
  if (client.isErr()) {
    return err(BrowserBreakGlassErrors.storeUnavailable({ doing: "be opened", reason: client.error.message }));
  }
  return ok(browserBreakGlassRowsOver({ client: client.value }));
}

/**
 * The read of the retired journal, for its one-time import: one entry per nonblank line, a grant where it decodes and
 * a placeholder where it does not — never the line's text. A link at the path is refused rather than followed.
 *
 * @param home the Slopweaver home it lived under
 * @returns the entries in line order, `absent`, or the refusal
 */
export function readBrowserBreakGlassImportFile({
  home,
}: {
  home: string;
}): Result<ImportSource<BrowserBreakGlassImportEntry>, BrowserBreakGlassError> {
  const path = stateHomePaths({ home }).browserBreakGlassJsonl;
  const records: BrowserBreakGlassImportEntry[] = [];
  try {
    readJsonlLines({
      noFollow: true,
      onLine: ({ index, line }) => {
        if (line.trim() === "") {
          return;
        }
        const grant = parseBrowserBreakGlassLine({ line });
        if (grant === undefined) {
          records.push({ grant: null, line: index + 1 });
          return;
        }
        records.push({ grant, line: index + 1 });
      },
      path,
      // A byte that is not UTF-8 arrives as one lone U+FFFD, so the line fails to decode and is kept as a placeholder
      // rather than stored as repaired text nobody wrote.
      strictUtf8: true,
    });
  } catch (cause) {
    if (isAbsentError({ error: cause, path })) {
      return ok({ state: "absent" });
    }
    return err(
      BrowserBreakGlassErrors.importUnreadable({
        path,
        reason: cause instanceof Error ? cause.message : "unknown failure",
      }),
    );
  }
  return ok({ records, state: "present" });
}

/**
 * The production seams: the real store and the real retired journal.
 *
 * @returns the seams {@link browserBreakGlassPort} runs over
 */
export function productionBrowserBreakGlassSeams(): BrowserBreakGlassSeams {
  return { connect: connectBrowserBreakGlassRows, readImportFile: readBrowserBreakGlassImportFile };
}

/**
 * The port the browser break-glass grants are reached through: the store. Composition roots only.
 *
 * @returns the port every production reader and writer uses
 */
export function browserBreakGlassPort(): BrowserBreakGlassPort {
  return storeBrowserBreakGlassPort({ seams: productionBrowserBreakGlassSeams() });
}
