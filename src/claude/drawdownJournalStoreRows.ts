/**
 * The production edges of the drawdown journal: the `claude_drawdown_event` statements, the one-time import of the
 * retired `claude-accounts/drawdown.jsonl`, and the port every call of `./drawdownJournalStore.ts` lands on.
 *
 * Every connection comes from `connectStore` — the checked entrance that refuses a missing selection, a remote host
 * and a stale database — and every failure becomes `CLAUDE_DRAWDOWN_STORE_UNAVAILABLE`, never an empty answer.
 *
 * ## The import keeps every line, in order
 *
 * The retired journal counted a line it could not parse rather than dropping it. So the import is TOLERANT where
 * `readJsonlImportSource` is strict: a valid line becomes its event's row, a malformed one an `unreadable` row
 * holding its exact text, a blank line nothing. Each row is keyed `import:<line>:<sha256>` — the line number keeps
 * two identical readings two observations — and inserted one at a time in file order, so the identity column keeps
 * the file's order. A line that is not UTF-8 refuses the whole import: a text column cannot hold its exact bytes, and
 * storing repaired text would be evidence nobody wrote. So does a line carrying U+0000, raw or as a `\u0000` escape:
 * Postgres stores that character in neither `text` nor `jsonb`, so the line could be kept only by changing it.
 *
 * The import's own rows are counted by their `import:` prefix against the marker's record count, so a marker over
 * fewer rows than it claims is refused rather than read as a shorter history (`../store/registerImportRows.ts`).
 */
import { randomUUID } from "node:crypto";

import { asc, count, like } from "drizzle-orm";

import { err, ok, type Result } from "#lib/result.js";

import { readJsonlLines } from "../corpus/corpusStore.js";
import { stateHomePaths } from "../stateHome.js";
import { connectStore, type StoreClient, type StoreWriter } from "../store/client.js";
import {
  ensureImported,
  type ImportOnceRows,
  type ImportSource,
  overConnection,
  type StoreStepFailure,
  sha256Hex,
  storeStep,
} from "../store/registerImport.js";
import { importOnceRegisterOver } from "../store/registerImportRows.js";
import { claudeDrawdownEventTable } from "../store/schema/claudeDrawdown.js";
import {
  type DrawdownJournalEvent,
  type DrawdownJournalRead,
  decodeDrawdownJournalEvent,
  parseDrawdownJournalLine,
} from "./drawdownJournal.js";
import {
  type ClaudeDrawdownError,
  ClaudeDrawdownErrors,
  type ClaudeDrawdownJournalPort,
} from "./drawdownJournalStore.js";

/** One row as an insert takes it. */
type DrawdownRowValues = typeof claudeDrawdownEventTable.$inferInsert;

/** The columns a read returns. */
const RETURNED = {
  event: claudeDrawdownEventTable.event,
  importKey: claudeDrawdownEventTable.importKey,
  kind: claudeDrawdownEventTable.kind,
};

/** One journal row as a read returns it. */
interface StoredDrawdownRow {
  readonly event: unknown;
  readonly importKey: string;
  readonly kind: string;
}

/** How wide the zero-padded line number in an import key is: enough for a journal of a billion lines. */
const IMPORT_LINE_DIGITS = 9;

/**
 * One event as a row: its kind, the event whole, and the columns a reader or a constraint keys on.
 *
 * @param event the journal event
 * @param importKey its idempotency key
 * @returns the row values
 */
export function drawdownEventRow({
  event,
  importKey,
}: {
  event: DrawdownJournalEvent;
  importKey: string;
}): DrawdownRowValues {
  const base = { event, importKey, kind: event.kind, rawLine: null };
  if (event.kind === "sample") {
    const sample = { occurredAt: event.observedAtIso, planAlias: event.planAlias, window: event.window };
    return { ...base, ...sample, incidentId: null };
  }
  const occurredAt = event.kind === "investigation-attempted" ? event.attemptedAtIso : event.recordedAtIso;
  return { ...base, incidentId: event.incidentId, occurredAt, planAlias: null, window: null };
}

/**
 * Read the retired journal for its one-time import, keeping every non-blank line as a row.
 *
 * @param home the Slopweaver home it lived under
 * @returns the rows in file order, `absent` when there is no file, or why it cannot be imported
 */
export function readDrawdownImportSource({
  home,
}: {
  home: string;
}): Result<ImportSource<DrawdownRowValues>, ClaudeDrawdownError> {
  const path = stateHomePaths({ home }).claudeDrawdownImportJsonl;
  const records: DrawdownRowValues[] = [];
  const undecodableLines: number[] = [];
  const nulLines: number[] = [];
  try {
    readJsonlLines({
      onLine: ({ index, line, undecodable }) => {
        if (undecodable) {
          undecodableLines.push(index + 1);
          return;
        }
        if (line.includes("\u0000") || line.includes("\\u0000")) {
          nulLines.push(index + 1);
          return;
        }
        if (line.trim() === "") {
          return;
        }
        const importKey = `import:${String(index + 1).padStart(IMPORT_LINE_DIGITS, "0")}:${sha256Hex({ text: line })}`;
        const parsed = parseDrawdownJournalLine({ line });
        if (parsed.isErr()) {
          records.push({ event: null, importKey, kind: "unreadable", rawLine: line });
          return;
        }
        records.push(drawdownEventRow({ event: parsed.value, importKey }));
      },
      path,
      strictUtf8: true,
    });
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") {
      return ok({ state: "absent" });
    }
    const reason = cause instanceof Error ? cause.message : "unknown failure";
    return err(ClaudeDrawdownErrors.importUnreadable({ path, reason }));
  }
  const undecodableLine = undecodableLines[0];
  if (undecodableLine !== undefined) {
    const reason = `line ${String(undecodableLine)} is not UTF-8, and storing repaired text would be evidence nobody wrote`;
    return err(ClaudeDrawdownErrors.importUnreadable({ path, reason }));
  }
  const nulLine = nulLines[0];
  if (nulLine !== undefined) {
    const reason = `line ${String(nulLine)} carries U+0000, which the store can hold in neither text nor jsonb`;
    return err(ClaudeDrawdownErrors.importUnreadable({ path, reason }));
  }
  return ok({ records, state: "present" });
}

/**
 * Decode stored rows into a journal read, in the order given.
 *
 * @param rows the rows, in replay order
 * @returns every event and the count of kept malformed lines, or the first row that does not decode
 */
function journalReadOf({
  rows,
}: {
  rows: readonly StoredDrawdownRow[];
}): Result<DrawdownJournalRead, ClaudeDrawdownError> {
  const events: DrawdownJournalEvent[] = [];
  let unreadable = 0;
  for (const row of rows) {
    if (row.kind === "unreadable") {
      unreadable += 1;
      continue;
    }
    const decoded = decodeDrawdownJournalEvent({ value: row.event });
    if (decoded.isErr()) {
      return err(ClaudeDrawdownErrors.storedEventInvalid({ detail: decoded.error.message, importKey: row.importKey }));
    }
    if (decoded.value.kind !== row.kind) {
      const detail = `its kind column says ${row.kind} and its event says ${decoded.value.kind}`;
      return err(ClaudeDrawdownErrors.storedEventInvalid({ detail, importKey: row.importKey }));
    }
    events.push(decoded.value);
  }
  return ok({ events, unreadable });
}

/** The row operations over one open connection. */
export interface DrawdownJournalRows extends ImportOnceRows<DrawdownRowValues> {
  readonly readAll: () => Promise<Result<readonly StoredDrawdownRow[], StoreStepFailure>>;
  readonly appendAll: (request: {
    readonly events: readonly DrawdownJournalEvent[];
  }) => Promise<Result<undefined, StoreStepFailure>>;
  readonly insertAttempt: (request: {
    readonly event: DrawdownJournalEvent;
  }) => Promise<Result<boolean, StoreStepFailure>>;
  readonly close: () => Promise<void>;
}

/**
 * Insert rows one at a time, in order, so the identity column keeps that order.
 *
 * @param tx the open transaction
 * @param rows the rows to insert
 */
async function insertInOrder({ rows, tx }: { rows: readonly DrawdownRowValues[]; tx: StoreWriter }): Promise<void> {
  for (const row of rows) {
    await tx.insert(claudeDrawdownEventTable).values(row).onConflictDoNothing();
  }
}

/**
 * The row operations over one open client.
 *
 * @param client the open store connection
 * @returns the operations, and the close the caller owns
 */
function drawdownJournalRowsOver({ client }: { client: StoreClient }): DrawdownJournalRows {
  return {
    ...importOnceRegisterOver<DrawdownRowValues>({
      client,
      insertRecords: ({ records, tx }) => insertInOrder({ rows: records, tx }),
      probeImportedRows: async ({ tx }) => {
        const counted = await tx.db
          .select({ rows: count() })
          .from(claudeDrawdownEventTable)
          .where(like(claudeDrawdownEventTable.importKey, "import:%"));
        return counted[0]!.rows;
      },
      register: "claude-drawdown",
    }),
    appendAll: ({ events }) =>
      storeStep({
        doing: "append to the drawdown journal",
        statement: async () => {
          const rows = events.map((event) => drawdownEventRow({ event, importKey: `written:${randomUUID()}` }));
          await client.db.transaction((tx) => insertInOrder({ rows, tx }));
          return undefined;
        },
      }),
    close: () => client.close(),
    insertAttempt: ({ event }) =>
      storeStep({
        doing: "claim the investigation",
        statement: async () => {
          const inserted = await client.db
            .insert(claudeDrawdownEventTable)
            .values(drawdownEventRow({ event, importKey: `written:${randomUUID()}` }))
            .onConflictDoNothing()
            .returning({ importKey: claudeDrawdownEventTable.importKey });
          return inserted.length > 0;
        },
      }),
    readAll: () =>
      storeStep({
        doing: "read the drawdown journal",
        statement: () =>
          client.db.select(RETURNED).from(claudeDrawdownEventTable).orderBy(asc(claudeDrawdownEventTable.ordinal)),
      }),
  };
}

/** The seams the port runs over: where a connection comes from, and the retired file's read. */
export interface DrawdownJournalSeams {
  readonly connect: (request: { readonly home: string }) => Promise<Result<DrawdownJournalRows, ClaudeDrawdownError>>;
  readonly readImportSource: (request: {
    readonly home: string;
  }) => Result<ImportSource<DrawdownRowValues>, ClaudeDrawdownError>;
}

/** A step failure in this domain's words: the store-unavailable refusal naming what did not finish. */
const unavailable: (failure: StoreStepFailure) => ClaudeDrawdownError = (failure) =>
  ClaudeDrawdownErrors.storeUnavailable({ doing: failure.doing, reason: failure.reason });

/**
 * Read the whole journal over an open connection, in replay order.
 *
 * @param rows the open connection's row operations
 * @returns the decoded read, or the refusal
 */
async function readWith({
  rows,
}: {
  rows: DrawdownJournalRows;
}): Promise<Result<DrawdownJournalRead, ClaudeDrawdownError>> {
  const read = await rows.readAll();
  if (read.isErr()) {
    return err(unavailable(read.error));
  }
  return journalReadOf({ rows: read.value });
}

/**
 * The port over whichever seams it is handed.
 *
 * @param seams the effects
 * @returns the port
 */
export function storeClaudeDrawdownJournalPort({ seams }: { seams: DrawdownJournalSeams }): ClaudeDrawdownJournalPort {
  const over = <T>({
    home,
    imported,
    body,
  }: {
    home: string;
    imported: boolean;
    body: (rows: DrawdownJournalRows) => Promise<Result<T, ClaudeDrawdownError>>;
  }): Promise<Result<T, ClaudeDrawdownError>> =>
    overConnection({
      body: async (rows) => {
        if (imported) {
          const ensured = await ensureImported({
            readSource: () => seams.readImportSource({ home }),
            rows,
            unavailable,
          });
          if (ensured.isErr()) {
            return err(ensured.error);
          }
        }
        return body(rows);
      },
      connect: () => seams.connect({ home }),
      unavailable,
    });
  return {
    append: ({ events, home }) =>
      over({
        body: async (rows) =>
          events.length === 0 ? ok(undefined) : (await rows.appendAll({ events })).mapErr(unavailable),
        home,
        imported: true,
      }),
    claimInvestigation: ({ event, home }) =>
      over({
        body: async (rows) =>
          (await rows.insertAttempt({ event })).map((won) => (won ? "claimed" : "already-claimed")).mapErr(unavailable),
        home,
        imported: true,
      }),
    peek: ({ home }) => over({ body: (rows) => readWith({ rows }), home, imported: false }),
    read: ({ home }) => over({ body: (rows) => readWith({ rows }), home, imported: true }),
  };
}

/**
 * Open the store a home selects, as the journal's row operations.
 *
 * @param home the Slopweaver home whose store selection is read
 * @returns the row operations, or the store's own refusal
 */
async function connectDrawdownJournalRows({
  home,
}: {
  home: string;
}): Promise<Result<DrawdownJournalRows, ClaudeDrawdownError>> {
  const client = await connectStore({ home });
  if (client.isErr()) {
    return err(ClaudeDrawdownErrors.storeUnavailable({ doing: "be opened", reason: client.error.message }));
  }
  return ok(drawdownJournalRowsOver({ client: client.value }));
}

/**
 * The production port: the store the home selects, and the retired file for its one-time import.
 *
 * @returns the port `./drawdownJournalStore.ts`'s lazy port hands every call to
 */
export function productionClaudeDrawdownJournalPort(): ClaudeDrawdownJournalPort {
  return storeClaudeDrawdownJournalPort({
    seams: { connect: connectDrawdownJournalRows, readImportSource: readDrawdownImportSource },
  });
}
