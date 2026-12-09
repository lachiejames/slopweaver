/**
 * The Claude drawdown journal over an in-memory store, for unit tests: the REAL port orchestration and the REAL
 * retired-file import read (`../claude/drawdownJournalStoreRows.ts`), with only the table and its import marker swapped
 * for arrays carrying the Postgres statements' semantics — insert order is replay order, an import marker is claimed
 * once, and an investigation attempt is unique per incident. A seam, not a mock (`.claude/rules/testing.md`).
 */

import { ClaudeDrawdownErrors, type ClaudeDrawdownJournalPort } from "../claude/drawdownJournalStore.js";
import {
  type DrawdownJournalRows,
  drawdownEventRow,
  readDrawdownImportSource,
  storeClaudeDrawdownJournalPort,
} from "../claude/drawdownJournalStoreRows.js";
import { err, ok } from "../lib/result.js";

/** One stored row: the columns the port reads back, and the incident an attempt is unique on. */
interface MemoryDrawdownRow {
  readonly event: unknown;
  readonly importKey: string;
  readonly kind: string;
  readonly incidentId: string | null;
}

/** The in-memory table and its import marker. */
export interface MemoryDrawdownStore {
  readonly rows: MemoryDrawdownRow[];
  marker: number | undefined;
  /** Every live append's key counter, so keys stay unique without a clock or a random source. */
  written: number;
}

/**
 * A fresh, empty in-memory journal with no import marker.
 *
 * @returns the store
 */
export function memoryDrawdownStore(): MemoryDrawdownStore {
  return { marker: undefined, rows: [], written: 0 };
}

/**
 * The row operations over the in-memory store.
 *
 * @param store the store the operations address
 * @returns the operations
 */
function memoryDrawdownRows({ store }: { store: MemoryDrawdownStore }): DrawdownJournalRows {
  const push = ({ row }: { row: ReturnType<typeof drawdownEventRow> }): void => {
    store.rows.push({
      event: row.event,
      importKey: row.importKey,
      incidentId: row.incidentId === undefined ? null : row.incidentId,
      kind: row.kind,
    });
  };
  return {
    appendAll: ({ events }) => {
      for (const event of events) {
        store.written += 1;
        push({ row: drawdownEventRow({ event, importKey: `written:${String(store.written)}` }) });
      }
      return Promise.resolve(ok(undefined));
    },
    claim: ({ source }) => {
      if (store.marker !== undefined) {
        return Promise.resolve(ok(false));
      }
      const records = source.state === "present" ? source.records : [];
      store.marker = records.length;
      for (const row of records) {
        push({ row });
      }
      return Promise.resolve(ok(true));
    },
    close: () => Promise.resolve(),
    insertAttempt: ({ event }) => {
      const incidentId = "incidentId" in event ? event.incidentId : null;
      // The unique index covers live attempts only, exactly as the migration declares it.
      const taken = store.rows.some(
        (row) =>
          row.kind === "investigation-attempted" &&
          row.incidentId === incidentId &&
          row.importKey.startsWith("written:"),
      );
      if (taken) {
        return Promise.resolve(ok(false));
      }
      store.written += 1;
      push({ row: drawdownEventRow({ event, importKey: `written:${String(store.written)}` }) });
      return Promise.resolve(ok(true));
    },
    marker: () => {
      if (store.marker === undefined) {
        return Promise.resolve(ok(undefined));
      }
      const observedRows = store.rows.filter((row) => row.importKey.startsWith("import:")).length;
      return Promise.resolve(ok({ observedRows, records: store.marker, tableHasRows: observedRows > 0 }));
    },
    readAll: () =>
      Promise.resolve(ok(store.rows.map((row) => ({ event: row.event, importKey: row.importKey, kind: row.kind })))),
  };
}

/**
 * The port over an in-memory store, importing the retired file from the home each call names.
 *
 * @param store the in-memory store, so a test can read the rows back; omitted, a fresh one
 * @returns the port
 */
export function memoryClaudeDrawdownJournalPort({
  store = memoryDrawdownStore(),
}: { store?: MemoryDrawdownStore } = {}): ClaudeDrawdownJournalPort {
  return storeClaudeDrawdownJournalPort({
    seams: {
      connect: () => Promise.resolve(ok(memoryDrawdownRows({ store }))),
      readImportSource: readDrawdownImportSource,
    },
  });
}

/** The reason every fixture outage carries, so a test can assert it reached the message. */
export const DRAWDOWN_FIXTURE_OUTAGE = "connect ECONNREFUSED 127.0.0.1:54322 (a fixture outage)";

/**
 * The port over a store that cannot be opened.
 *
 * @returns the port, every operation of which answers `CLAUDE_DRAWDOWN_STORE_UNAVAILABLE`
 */
export function unavailableClaudeDrawdownJournalPort(): ClaudeDrawdownJournalPort {
  return storeClaudeDrawdownJournalPort({
    seams: {
      connect: () =>
        Promise.resolve(
          err(ClaudeDrawdownErrors.storeUnavailable({ doing: "be opened", reason: DRAWDOWN_FIXTURE_OUTAGE })),
        ),
      readImportSource: readDrawdownImportSource,
    },
  });
}
