/**
 * The supervisor stream over in-memory stores, for unit tests: the REAL port (`src/events/store.ts`) and the real
 * register orchestration with the real retired-file import, the database alone swapped (`./ledgerFake.ts`,
 * `./keyedRegisterFake.ts`). The cursor register shares one in-memory store with the ledger's companion import, as
 * the two share one transaction in production.
 */
import type { SupervisorEventCursorDocument } from "../events/cursor.js";
import { decodeSupervisorEventCursor } from "../events/cursor.js";
import type { SupervisorEventStoreError } from "../events/errors.js";
import {
  SUPERVISOR_CURSOR_ERRORS,
  SUPERVISOR_EVENT_LEDGER_ERRORS,
  type SupervisorEventPort,
  supervisorEventPortOver,
} from "../events/store.js";
import {
  readRetiredSupervisorCursors,
  refuseCursorImportOutsideStream,
  supervisorEventImportFiles,
} from "../events/supervisorEventHomeImport.js";
import { type InMemoryKeyedRegister, inMemoryKeyedRegister, memoryKeyedStore } from "./keyedRegisterFake.js";
import { type InMemoryLedger, inMemoryLedger } from "./ledgerFake.js";

/** The fixed instant every fake line and cursor is stamped with, unless a test passes its own clock. */
export const SUPERVISOR_FAKE_NOW = new Date("2026-12-09T00:00:00.000Z");

/** The port, and the two in-memory stores under it so a test can seed, inspect or break them. */
export interface InMemorySupervisorEvents {
  readonly port: SupervisorEventPort;
  readonly ledger: InMemoryLedger<SupervisorEventStoreError>;
  readonly cursors: InMemoryKeyedRegister<SupervisorEventCursorDocument, SupervisorEventStoreError>;
}

/**
 * A supervisor stream over empty in-memory stores.
 *
 * @param now the clock lines and cursors are stamped with
 * @returns the port and its stores
 */
export function inMemorySupervisorEvents({
  now = () => SUPERVISOR_FAKE_NOW,
}: { now?: () => Date } = {}): InMemorySupervisorEvents {
  const cursorStore = memoryKeyedStore();
  const ledger = inMemoryLedger<SupervisorEventStoreError>({
    companion: { into: cursorStore, readCursors: readRetiredSupervisorCursors, register: "supervisor-event-cursors" },
    errors: SUPERVISOR_EVENT_LEDGER_ERRORS,
    importFiles: supervisorEventImportFiles,
    now,
    seed: [],
  });
  const cursors = inMemoryKeyedRegister<SupervisorEventCursorDocument, SupervisorEventStoreError>({
    decodeStored: decodeSupervisorEventCursor,
    errors: SUPERVISOR_CURSOR_ERRORS,
    now,
    readImport: refuseCursorImportOutsideStream,
    seed: [],
    store: cursorStore,
  });
  return { cursors, ledger, port: supervisorEventPortOver({ cursors, ledger, now }) };
}
