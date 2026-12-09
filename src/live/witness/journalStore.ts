/**
 * The witness journal as a port over the `slack-witness-outcomes` ledger: append one event, read every event back.
 *
 * One stream, one row per physical line, in `seq` order. Each append is durable before the call returns, as the
 * fsynced queue line it replaces was.
 *
 * **The read refuses the WHOLE journal on one malformed line**, where `../turn/supersession/store.ts`'s audit read
 * tolerates one. The difference is what the rows are for: every reader of this journal is about to decide whether to
 * boot a worker or write a terminal, and the row it skipped may be the live dispatch or the terminal that makes that act
 * a duplicate. A store that cannot be reached is `WITNESS_JOURNAL_STORE_UNAVAILABLE`, a refusal — never an empty journal.
 * A malformed line names the line it was imported as (`lineNumber` of the old file) or, for a line the store itself was
 * handed, its `seq`.
 */
import { err, ok, type Result } from "#lib/result.js";
import {
  forEachLedgerPage,
  type LedgerOperations,
  ledgerLineText,
  ledgerRegister,
  productionLedgerSeams,
} from "../../store/ledgerRegister.js";
import { type WitnessJournalError, WitnessJournalErrors } from "./errors.js";
import { parseWitnessJournalLine } from "./journal.js";
import type { WitnessJournalEvent } from "./types.js";
import { witnessJournalImportFiles } from "./witnessJournalHomeImport.js";

/** The locator a refusal names for the journal, in place of the file path it used to be. */
const WITNESS_JOURNAL_LOCATOR = "store:slack-witness-outcomes";

/** The witness journal's whole surface. */
export interface WitnessJournalPort {
  /** Append one event, durably. */
  readonly append: (request: {
    readonly home: string;
    readonly event: WitnessJournalEvent;
  }) => Promise<Result<void, WitnessJournalError>>;
  /** Every event in order, refusing the whole journal on the first malformed line. */
  readonly read: (request: {
    readonly home: string;
  }) => Promise<Result<readonly WitnessJournalEvent[], WitnessJournalError>>;
}

/** The failure factories the store plumbing is handed. */
const WITNESS_LEDGER_ERRORS = {
  alreadyAppended: ({ uniqueKey }: { uniqueKey: string; seq: number }): WitnessJournalError =>
    WitnessJournalErrors.writeFailed({ cause: `key ${uniqueKey} is already taken`, path: WITNESS_JOURNAL_LOCATOR }),
  importUnreadable: WitnessJournalErrors.importUnreadable,
  lineInvalid: ({ detail }: { detail: string }): WitnessJournalError =>
    WitnessJournalErrors.writeFailed({ cause: detail, path: WITNESS_JOURNAL_LOCATOR }),
  storeUnavailable: WitnessJournalErrors.storeUnavailable,
};

/**
 * The journal port over whichever ledger operations it is handed.
 *
 * @param ledger the `slack-witness-outcomes` ledger's operations
 * @returns the port
 */
export function witnessJournalPortOver({
  ledger,
}: {
  ledger: LedgerOperations<WitnessJournalError>;
}): WitnessJournalPort {
  return {
    append: async ({ home, event }) => {
      const appended = await ledger.append({ home, line: JSON.stringify(event), stream: "", uniqueKey: undefined });
      return appended.isErr() ? err(appended.error) : ok(undefined);
    },
    read: async ({ home }) => {
      const events: WitnessJournalEvent[] = [];
      let malformed: WitnessJournalError | undefined;
      const visited = await forEachLedgerPage({
        home,
        ledger,
        pageSize: 1000,
        stream: undefined,
        visit: (page) => {
          for (const stored of page) {
            if (malformed !== undefined) {
              return;
            }
            let lineNumber = stored.seq;
            if (stored.importLineNumber !== null) {
              lineNumber = stored.importLineNumber;
            }
            const text = ledgerLineText({ line: stored.line });
            if (text === undefined) {
              malformed = WitnessJournalErrors.lineMalformed({
                detail: "not UTF-8",
                lineNumber,
                path: WITNESS_JOURNAL_LOCATOR,
              });
              return;
            }
            const parsed = parseWitnessJournalLine({ line: text, lineNumber, path: WITNESS_JOURNAL_LOCATOR });
            if (parsed.isErr()) {
              malformed = parsed.error;
              return;
            }
            events.push(parsed.value);
          }
        },
      });
      if (visited.isErr()) {
        return err(visited.error);
      }
      return malformed === undefined ? ok(events) : err(malformed);
    },
  };
}

/**
 * The production witness journal: the store the home selects, the old file imported once.
 *
 * @returns the port every witness verb and the listener's tap are handed
 */
export function witnessJournalPort(): WitnessJournalPort {
  return witnessJournalPortOver({
    ledger: ledgerRegister({
      seams: productionLedgerSeams({
        errors: WITNESS_LEDGER_ERRORS,
        importFiles: witnessJournalImportFiles,
        ledger: "slack-witness-outcomes",
      }),
    }),
  });
}
