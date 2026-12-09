/**
 * The sync-run ledger over an in-memory store, for unit tests: the REAL port (`src/syncRun/store.ts`) and the real
 * ledger orchestration with the real retired-file import (`src/syncRun/syncRunHomeImport.ts`), the database alone
 * swapped (`./ledgerFake.ts`).
 */
import type { SyncRunStoreError } from "../syncRun/errors.js";
import { SYNC_RUN_LEDGER_ERRORS, type SyncRunPort, syncRunPortOver } from "../syncRun/store.js";
import { syncRunImportFiles } from "../syncRun/syncRunHomeImport.js";
import { type InMemoryLedger, inMemoryLedger } from "./ledgerFake.js";

/** The fixed instant every fake line is stamped with. */
export const SYNC_RUN_FAKE_NOW = new Date("2026-12-09T00:00:00.000Z");

/** The port, and the in-memory ledger under it so a test can inspect or break it. */
export interface InMemorySyncRuns {
  readonly port: SyncRunPort;
  readonly ledger: InMemoryLedger<SyncRunStoreError>;
}

/**
 * A sync-run ledger over an empty in-memory store.
 *
 * @returns the port and its ledger
 */
export function inMemorySyncRuns(): InMemorySyncRuns {
  const ledger = inMemoryLedger<SyncRunStoreError>({
    errors: SYNC_RUN_LEDGER_ERRORS,
    importFiles: syncRunImportFiles,
    now: () => SYNC_RUN_FAKE_NOW,
    seed: [],
  });
  return { ledger, port: syncRunPortOver({ ledger }) };
}
