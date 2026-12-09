/**
 * The failures of the three Slack ask ledgers (`slack-asks`, `slack-ignored-asks`, `slack-ignored-conversations`),
 * one union shared by all three and told apart by its `ledger` field.
 *
 * The store plumbing (`src/store/ledgerRegister.ts`) owns no failure type; these factories are what it is handed.
 */

/** The three ledgers the ask ports sit over. */
export type AskLedgerName = "slack-asks" | "slack-ignored-asks" | "slack-ignored-conversations";

/** The store could not be selected, reached or queried. */
export interface AskLedgerStoreUnavailableError {
  readonly code: "ASK_LEDGER_STORE_UNAVAILABLE";
  readonly ledger: AskLedgerName;
  readonly message: string;
}

/** A legacy file of the ledger, or the listing of them, would not read. */
export interface AskLedgerImportUnreadableError {
  readonly code: "ASK_LEDGER_IMPORT_UNREADABLE";
  readonly ledger: AskLedgerName;
  readonly message: string;
  readonly source: string;
}

/** An append handed the store something that is not one physical line. */
export interface AskLedgerLineInvalidError {
  readonly code: "ASK_LEDGER_LINE_INVALID";
  readonly ledger: AskLedgerName;
  readonly message: string;
}

/** An at-most-once append found its key already taken (a `captured` event for an ask already captured). */
export interface AskLedgerAlreadyAppendedError {
  readonly code: "ASK_LEDGER_ALREADY_APPENDED";
  readonly ledger: AskLedgerName;
  readonly message: string;
  readonly seq: number;
  readonly uniqueKey: string;
}

export type AskLedgerError =
  | AskLedgerStoreUnavailableError
  | AskLedgerImportUnreadableError
  | AskLedgerLineInvalidError
  | AskLedgerAlreadyAppendedError;

/** The factories every ask ledger's port is built with; each takes the ledger it speaks for. */
export const AskLedgerErrors = {
  alreadyAppended: ({
    ledger,
    seq,
    uniqueKey,
  }: {
    ledger: AskLedgerName;
    seq: number;
    uniqueKey: string;
  }): AskLedgerAlreadyAppendedError => ({
    code: "ASK_LEDGER_ALREADY_APPENDED",
    ledger,
    message: `the ${ledger} ledger already holds a line for ${uniqueKey} (seq ${seq})`,
    seq,
    uniqueKey,
  }),
  importUnreadable: ({
    detail,
    ledger,
    source,
  }: {
    detail: string;
    ledger: AskLedgerName;
    source: string;
  }): AskLedgerImportUnreadableError => ({
    code: "ASK_LEDGER_IMPORT_UNREADABLE",
    ledger,
    message: `the ${ledger} ledger's old file ${source} could not be imported: ${detail}`,
    source,
  }),
  lineInvalid: ({ detail, ledger }: { detail: string; ledger: AskLedgerName }): AskLedgerLineInvalidError => ({
    code: "ASK_LEDGER_LINE_INVALID",
    ledger,
    message: `the ${ledger} ledger refused a line: ${detail}`,
  }),
  storeUnavailable: ({
    doing,
    ledger,
    reason,
  }: {
    doing: string;
    ledger: AskLedgerName;
    reason: string;
  }): AskLedgerStoreUnavailableError => ({
    code: "ASK_LEDGER_STORE_UNAVAILABLE",
    ledger,
    message: `the ${ledger} ledger's store could not ${doing}: ${reason}`,
  }),
} as const;
