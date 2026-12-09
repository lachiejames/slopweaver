/**
 * The witness journal's REAL port over a fresh in-memory ledger, for a unit test that reads or writes witness
 * outcomes — the stand-down and `helped` reads are then the shipped ones. A plain fake, not a mock
 * (`.claude/rules/testing.md`).
 */
import { type WitnessJournalError, WitnessJournalErrors } from "../live/witness/errors.js";
import { type WitnessJournalPort, witnessJournalPortOver } from "../live/witness/journalStore.js";
import { witnessJournalImportFiles } from "../live/witness/witnessJournalHomeImport.js";
import { type InMemoryLedger, inMemoryLedger } from "./ledgerFake.js";

/**
 * A fresh, empty witness journal, with the in-memory ledger behind it for a test to seed, fail or read back.
 *
 * @returns the port, over an in-memory `slack-witness-outcomes` ledger that imports the retired file on first use,
 *   and that ledger
 */
export function memoryWitnessJournal(): {
  readonly journal: WitnessJournalPort;
  readonly ledger: InMemoryLedger<WitnessJournalError>;
} {
  const ledger = inMemoryLedger({
    errors: {
      alreadyAppended: ({ uniqueKey }) =>
        WitnessJournalErrors.writeFailed({ cause: `key ${uniqueKey} is taken`, path: "store:slack-witness-outcomes" }),
      importUnreadable: WitnessJournalErrors.importUnreadable,
      lineInvalid: ({ detail }) =>
        WitnessJournalErrors.writeFailed({ cause: detail, path: "store:slack-witness-outcomes" }),
      storeUnavailable: WitnessJournalErrors.storeUnavailable,
    },
    importFiles: witnessJournalImportFiles,
    now: () => new Date("2026-12-01T00:00:00.000Z"),
    seed: [],
  });
  return { journal: witnessJournalPortOver({ ledger }), ledger };
}

/**
 * A fresh, empty witness journal.
 *
 * @returns the port, over an in-memory `slack-witness-outcomes` ledger that imports the retired file on first use
 */
export function inMemoryWitnessJournal(): WitnessJournalPort {
  return memoryWitnessJournal().journal;
}
