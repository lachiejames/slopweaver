/**
 * The console sync failure ledger over an in-memory store, for unit tests: the REAL port
 * (`src/live/consoleSyncFailureStore.ts`) and the real ledger orchestration with the real retired-file import
 * (`src/live/consoleSyncFailureHomeImport.ts`), the database alone swapped (`./ledgerFake.ts`).
 */
import type { ConsoleSyncFailureStoreError } from "../live/consoleSyncFailureErrors.js";
import { consoleSyncFailureImportFiles } from "../live/consoleSyncFailureHomeImport.js";
import {
  CONSOLE_SYNC_FAILURE_LEDGER_ERRORS,
  type ConsoleSyncFailurePort,
  consoleSyncFailurePortOver,
} from "../live/consoleSyncFailureStore.js";
import { type InMemoryLedger, inMemoryLedger } from "./ledgerFake.js";

/** The fixed instant every fake line is stamped with. */
export const CONSOLE_SYNC_FAILURE_FAKE_NOW = new Date("2026-12-09T00:00:00.000Z");

/** The port, and the in-memory ledger under it so a test can inspect or break it. */
export interface InMemoryConsoleSyncFailures {
  readonly port: ConsoleSyncFailurePort;
  readonly ledger: InMemoryLedger<ConsoleSyncFailureStoreError>;
}

/**
 * A console sync failure ledger over an in-memory store.
 *
 * @param seed lines the console inserted before any read, in order; the retired file is still imported on first read
 * @returns the port and its ledger
 */
export function inMemoryConsoleSyncFailures({
  seed = [],
}: { seed?: readonly string[] } = {}): InMemoryConsoleSyncFailures {
  const ledger = inMemoryLedger<ConsoleSyncFailureStoreError>({
    errors: CONSOLE_SYNC_FAILURE_LEDGER_ERRORS,
    importFiles: consoleSyncFailureImportFiles,
    now: () => CONSOLE_SYNC_FAILURE_FAKE_NOW,
    seed: seed.map((line) => ({ line, stream: "" })),
  });
  return { ledger, port: consoleSyncFailurePortOver({ ledger }) };
}
