/**
 * The one door the browser break-glass grants are read and recorded through, and its orchestration over injected
 * seams.
 *
 * The `browser_break_glass_grant` table is the authority (`../store/schema/browserBreakGlass.ts`). The retired
 * `ledgers/browser-break-glass.jsonl` is imported ONCE by the shared protocol in `../store/registerImport.ts`, on the
 * first operation of any connection, read or record — a grant recorded before any read must not strand the file's
 * history behind a table that is no longer empty. Every caller then reads the TABLE, never the file it decoded.
 *
 * ## A store outage is a refusal, never "no waiver"
 *
 * Every store failure is `BROWSER_BREAK_GLASS_STORE_UNAVAILABLE`, and NONE of them reads the file or answers an empty
 * set of grants. "No waiver" is the refusing side on a page the register refuses every write on, but on a
 * read-before-write page an action would still run, with nobody told the waiver state was never established — so
 * the browser verbs stop before touching the page instead (`../cli/commands/browser/sessionShell.ts`).
 *
 * ## One insert, never retried
 *
 * A record is one transaction: insert the grant, count the session's grants, commit. Nothing replays it. A close that
 * fails after the commit still refuses, by `overConnection`'s shared rule, so the refusal cannot claim nothing was
 * recorded: `browser break-glass` says the grant MAY stand, and a second take is visible as a second row.
 *
 * ## What it cannot see, stated rather than discovered
 *
 * A seat still running code from before the move can append to the old file after the import. That grant is not
 * captured, and the import marker makes the file permanently ignored — the upgrade boundary every register on the
 * shared protocol carries, not grounds for a file fallback. Two first operations racing can both see no marker and
 * both read the file; the loser's claim inserts nothing and it answers from the table like every other caller, so a
 * read after the commit decides nothing. `store share` still measures the file's size while it is on disk, as it
 * does every register's, and reads no grant from it.
 *
 * Every effect arrives through {@link BrowserBreakGlassSeams}, so a unit test drives every branch over a plain
 * in-memory fake (`src/__tests__/browserBreakGlassFixture.ts` — a seam, not a mock). The Postgres half and the
 * production factory are `./breakGlassStoreRows.ts`; what only a real database can prove is the opt-in
 * `src/__tests__/integration/browserBreakGlassStore.test.ts`.
 */
import { err, ok, type Result } from "#lib/result.js";

import {
  ensureImported,
  type ImportOnceRows,
  type ImportSource,
  markerRefusal,
  overConnection,
  type StoreStepFailure,
} from "../store/registerImport.js";
import { type BrowserBreakGlassGrant, decodeBrowserBreakGlassGrant } from "./breakGlass.js";
import { type BrowserBreakGlassError, BrowserBreakGlassErrors } from "./breakGlassErrors.js";

/**
 * What recording one grant committed: where it sits in the record, and how many this session has now taken.
 *
 * @internal — named only through {@link BrowserBreakGlassPort}'s `record`, which is how a caller reaches it.
 */
export interface BrowserBreakGlassRecordReceipt {
  readonly sequence: number;
  readonly takenBySession: number;
}

/** The grants' two operations, as one value a caller threads. */
export interface BrowserBreakGlassPort {
  /** Every grant one session holds, oldest first — expired ones too; the caller judges expiry. */
  readonly readForSession: (request: {
    readonly home: string;
    readonly sessionId: string;
  }) => Promise<Result<readonly BrowserBreakGlassGrant[], BrowserBreakGlassError>>;
  /** Record one grant, in one insert attempt. */
  readonly record: (request: {
    readonly home: string;
    readonly grant: BrowserBreakGlassGrant;
  }) => Promise<Result<BrowserBreakGlassRecordReceipt, BrowserBreakGlassError>>;
}

/** One legacy journal line, ready to store: its grant, or `null` when it would not decode. */
export interface BrowserBreakGlassImportEntry {
  readonly grant: BrowserBreakGlassGrant | null;
  /** The 1-based line it was read from. */
  readonly line: number;
}

/** One stored row as the store returned it, undecoded. */
export interface StoredBrowserBreakGlassRow {
  readonly sequence: number;
  readonly sessionId: string | null;
  readonly reason: string | null;
  readonly issuedAtIso: string | null;
  readonly expiresAtIso: string | null;
  readonly page: string | null;
}

/** The row operations one open connection offers, and the handle that closes it. */
export interface BrowserBreakGlassRows extends ImportOnceRows<BrowserBreakGlassImportEntry> {
  /** One session's rows, in `seq` order. */
  readonly readForSession: (request: {
    readonly sessionId: string;
  }) => Promise<Result<readonly StoredBrowserBreakGlassRow[], StoreStepFailure>>;
  /** Insert one grant and count the session's grants, in one transaction. */
  readonly record: (request: {
    readonly grant: BrowserBreakGlassGrant;
  }) => Promise<Result<BrowserBreakGlassRecordReceipt, StoreStepFailure>>;
  readonly close: () => Promise<void>;
}

/** Every effect the grants' store half performs. */
export interface BrowserBreakGlassSeams {
  /** Open the store for one home, refusing with `BROWSER_BREAK_GLASS_STORE_UNAVAILABLE` when it cannot be. */
  readonly connect: (request: {
    readonly home: string;
  }) => Promise<Result<BrowserBreakGlassRows, BrowserBreakGlassError>>;
  /** The read of the retired journal, consulted only when no import marker exists. */
  readonly readImportFile: (request: {
    readonly home: string;
  }) => Result<ImportSource<BrowserBreakGlassImportEntry>, BrowserBreakGlassError>;
}

/**
 * Decode one stored row strictly: a row the session query returned is a whole grant, or it is corrupt and named.
 *
 * @param row the row
 * @returns the grant, or the refusal naming the row
 */
function decodeStored({
  row,
}: {
  row: StoredBrowserBreakGlassRow;
}): Result<BrowserBreakGlassGrant, BrowserBreakGlassError> {
  const grant = decodeBrowserBreakGlassGrant({
    value: {
      expiresAtIso: row.expiresAtIso,
      issuedAtIso: row.issuedAtIso,
      reason: row.reason,
      sessionId: row.sessionId,
      ...(row.page === null ? {} : { page: row.page }),
    },
  });
  if (grant === undefined) {
    return err(BrowserBreakGlassErrors.storedInvalid({ sequence: row.sequence }));
  }
  return ok(grant);
}

/**
 * Run the one-time import over an open connection.
 *
 * @param home the state home whose retired journal is the import source
 * @param rows the open connection
 * @param seams where the journal read comes from
 * @returns nothing once the table is the whole record, or the refusal
 */
async function imported({
  home,
  rows,
  seams,
}: {
  home: string;
  rows: BrowserBreakGlassRows;
  seams: BrowserBreakGlassSeams;
}): Promise<Result<undefined, BrowserBreakGlassError>> {
  return ensureImported({
    readSource: () => seams.readImportFile({ home }),
    rows,
    unavailable: BrowserBreakGlassErrors.storeUnavailable,
  });
}

/**
 * Check an EMPTY session read against the marker once more: the marker probe and the read are separate statements,
 * so a table emptied between them would otherwise read as a session holding no grant. The whole-table probe, not the
 * session's count, is what the marker is judged by — a session holding none is an ordinary answer.
 *
 * @param rows the open connection
 * @param rowCount how many rows the session read returned
 * @returns nothing when the read may stand, or the refusal
 */
async function confirmEmptySessionRead({
  rows,
  rowCount,
}: {
  rows: BrowserBreakGlassRows;
  rowCount: number;
}): Promise<Result<undefined, BrowserBreakGlassError>> {
  if (rowCount > 0) {
    return ok(undefined);
  }
  const marked = await rows.marker();
  if (marked.isErr()) {
    return err(BrowserBreakGlassErrors.storeUnavailable(marked.error));
  }
  if (marked.value === undefined) {
    return err(
      BrowserBreakGlassErrors.storeUnavailable({
        doing: "read the browser break-glass import marker",
        reason: "the marker the import wrote is gone",
      }),
    );
  }
  const refused = markerRefusal({ marker: marked.value });
  if (refused !== undefined) {
    return err(BrowserBreakGlassErrors.storeUnavailable(refused));
  }
  return ok(undefined);
}

/**
 * One session's grants over an open connection, the import run first.
 *
 * @param home the state home whose store and retired journal are meant
 * @param sessionId the session whose grants are read
 * @param rows the open connection
 * @param seams where the journal read comes from
 * @returns the grants oldest first, or the refusal
 */
async function readWith({
  home,
  sessionId,
  rows,
  seams,
}: {
  home: string;
  sessionId: string;
  rows: BrowserBreakGlassRows;
  seams: BrowserBreakGlassSeams;
}): Promise<Result<readonly BrowserBreakGlassGrant[], BrowserBreakGlassError>> {
  const ready = await imported({ home, rows, seams });
  if (ready.isErr()) {
    return err(ready.error);
  }
  const stored = await rows.readForSession({ sessionId });
  if (stored.isErr()) {
    return err(BrowserBreakGlassErrors.storeUnavailable(stored.error));
  }
  const held = await confirmEmptySessionRead({ rowCount: stored.value.length, rows });
  if (held.isErr()) {
    return err(held.error);
  }
  const grants: BrowserBreakGlassGrant[] = [];
  for (const row of stored.value) {
    const decoded = decodeStored({ row });
    if (decoded.isErr()) {
      return err(decoded.error);
    }
    grants.push(decoded.value);
  }
  return ok(grants);
}

/**
 * Record one grant over an open connection, the import run first.
 *
 * @param home the state home whose store and retired journal are meant
 * @param grant the grant to record
 * @param rows the open connection
 * @param seams where the journal read comes from
 * @returns what the record committed, or the refusal
 */
async function recordWith({
  home,
  grant,
  rows,
  seams,
}: {
  home: string;
  grant: BrowserBreakGlassGrant;
  rows: BrowserBreakGlassRows;
  seams: BrowserBreakGlassSeams;
}): Promise<Result<BrowserBreakGlassRecordReceipt, BrowserBreakGlassError>> {
  const ready = await imported({ home, rows, seams });
  if (ready.isErr()) {
    return err(ready.error);
  }
  const recorded = await rows.record({ grant });
  if (recorded.isErr()) {
    return err(BrowserBreakGlassErrors.storeUnavailable(recorded.error));
  }
  return ok(recorded.value);
}

/**
 * A break-glass port whose authority is the store, over whichever seams it is handed.
 *
 * @param seams the effects — production's are `./breakGlassStoreRows.ts`'s
 * @returns the port
 */
export function storeBrowserBreakGlassPort({ seams }: { seams: BrowserBreakGlassSeams }): BrowserBreakGlassPort {
  return {
    readForSession: ({ home, sessionId }) =>
      overConnection({
        body: (rows) => readWith({ home, rows, seams, sessionId }),
        connect: () => seams.connect({ home }),
        unavailable: BrowserBreakGlassErrors.storeUnavailable,
      }),
    record: ({ home, grant }) =>
      overConnection({
        body: (rows) => recordWith({ grant, home, rows, seams }),
        connect: () => seams.connect({ home }),
        unavailable: BrowserBreakGlassErrors.storeUnavailable,
      }),
  };
}
