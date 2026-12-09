/**
 * The witness journal's REAL port over a fresh in-memory ledger, for a unit test that reads or writes witness
 * outcomes — the stand-down and `helped` reads are then the shipped ones. A plain fake, not a mock
 * (`.claude/rules/testing.md`).
 */
import { WitnessJournalErrors } from "../live/witness/errors.js";
import { type WitnessJournalPort, witnessJournalPortOver } from "../live/witness/journalStore.js";
import { witnessJournalImportFiles } from "../live/witness/witnessJournalHomeImport.js";
import { inMemoryLedger } from "./ledgerFake.js";

/**
 * A fresh, empty witness journal.
 *
 * @returns the port, over an in-memory `slack-witness-outcomes` ledger that imports the retired file on first use
 */
export function inMemoryWitnessJournal(): WitnessJournalPort {
  return witnessJournalPortOver({
    ledger: inMemoryLedger({
      errors: {
        alreadyAppended: ({ uniqueKey }) => WitnessJournalErrors.writeFailed({ cause: uniqueKey, path: "store" }),
        importUnreadable: WitnessJournalErrors.importUnreadable,
        lineInvalid: ({ detail }) => WitnessJournalErrors.writeFailed({ cause: detail, path: "store" }),
        storeUnavailable: WitnessJournalErrors.storeUnavailable,
      },
      importFiles: witnessJournalImportFiles,
      now: () => new Date("2026-12-01T00:00:00.000Z"),
      seed: [],
    }),
  });
}
