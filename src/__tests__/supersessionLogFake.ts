/**
 * The `slack-supersessions` journal over an in-memory ledger, for tests: the REAL port and the real one-time import of
 * the home's retired `supersessions.jsonl`, the database alone swapped (`./ledgerFake.ts`).
 */
import {
  SUPERSESSION_LEDGER_ERRORS,
  type SupersessionLogPort,
  supersessionLogPortOver,
} from "../live/turn/supersession/port.js";
import { supersessionImportFiles } from "../live/turn/supersession/supersessionHomeImport.js";
import { inMemoryLedger } from "./ledgerFake.js";

/**
 * A supersession journal over an empty in-memory ledger.
 *
 * @returns the port, whose `read` a test asserts the journalled rows through
 */
export function inMemorySupersessionLog(): SupersessionLogPort {
  return supersessionLogPortOver({
    ledger: inMemoryLedger({
      errors: SUPERSESSION_LEDGER_ERRORS,
      importFiles: supersessionImportFiles,
      now: () => new Date("2026-12-01T00:00:00.000Z"),
      seed: [],
    }),
  });
}
