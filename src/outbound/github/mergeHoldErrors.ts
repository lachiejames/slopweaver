/**
 * Why the merge hold register (singleton `github-merge-holds`) or its journal (ledger `github-hold-ledger`) could not
 * be read or written — one domain, one union, because both are the merge hold's own records and every caller
 * branches on the same question: is this an outage, a damaged record, or another writer that got there first.
 *
 * The landing verbs FAIL CLOSED on every one of them: `github merge`, `github enqueue` and `github lap` refuse when
 * the hold register cannot be read, because a hold that could not be seen is one that cannot be shown not to stand.
 */

/** The store could not be selected, reached or queried for the hold register. */
export interface MergeHoldStoreUnavailableError {
  readonly code: "MERGE_HOLD_STORE_UNAVAILABLE";
  readonly message: string;
}

/** The stored hold document is not one this build can decode. */
export interface MergeHoldInvalidError {
  readonly code: "MERGE_HOLD_INVALID";
  readonly message: string;
  readonly source: string;
}

/** The retired `merge-hold.json` is there and would not read or decode during the one-time import. */
export interface MergeHoldImportUnreadableError {
  readonly code: "MERGE_HOLD_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** Another hold or release landed between this run's read and its write. */
export interface MergeHoldRevisionConflictError {
  readonly code: "MERGE_HOLD_REVISION_CONFLICT";
  readonly message: string;
  /** The revision this run read; 0 when it read no row at all. */
  readonly expectedRevision: number;
}

/** The store could not be selected, reached or queried for the hold journal. */
export interface HoldLedgerStoreUnavailableError {
  readonly code: "HOLD_LEDGER_STORE_UNAVAILABLE";
  readonly message: string;
}

/** The retired `hold-ledger.jsonl` exists and would not read during the one-time import. */
export interface HoldLedgerImportUnreadableError {
  readonly code: "HOLD_LEDGER_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** The journal refused a row's line as one it can never hold. */
export interface HoldLedgerLineRefusedError {
  readonly code: "HOLD_LEDGER_LINE_REFUSED";
  readonly message: string;
}

/** Every way the merge hold's register and journal refuse. */
export type MergeHoldStoreError =
  | HoldLedgerImportUnreadableError
  | HoldLedgerLineRefusedError
  | HoldLedgerStoreUnavailableError
  | MergeHoldImportUnreadableError
  | MergeHoldInvalidError
  | MergeHoldRevisionConflictError
  | MergeHoldStoreUnavailableError;

/** The one factory for every {@link MergeHoldStoreError}. */
export const MergeHoldStoreErrors = {
  holdLedgerImportUnreadable: ({
    source,
    detail,
  }: {
    source: string;
    detail: string;
  }): HoldLedgerImportUnreadableError => ({
    code: "HOLD_LEDGER_IMPORT_UNREADABLE",
    message:
      `the hold journal's one-time import could not read ${source} (${detail}) — repair or remove that file, then ` +
      "re-run; nothing was imported",
    source,
  }),
  holdLedgerLineRefused: ({ detail }: { detail: string }): HoldLedgerLineRefusedError => ({
    code: "HOLD_LEDGER_LINE_REFUSED",
    message: `the hold journal refused the row's line: ${detail}`,
  }),
  holdLedgerStoreUnavailable: ({
    doing,
    reason,
  }: {
    doing: string;
    reason: string;
  }): HoldLedgerStoreUnavailableError => ({
    code: "HOLD_LEDGER_STORE_UNAVAILABLE",
    message: `the hold journal's store could not ${doing}: ${reason}`,
  }),
  importUnreadable: ({ source, detail }: { source: string; detail: string }): MergeHoldImportUnreadableError => ({
    code: "MERGE_HOLD_IMPORT_UNREADABLE",
    message:
      `the merge hold's one-time import could not read ${source} (${detail}) — a hold there cannot be ruled out, so ` +
      "every landing in this home is refused; repair or remove that file, then re-run",
    source,
  }),
  invalid: ({ source, detail }: { source: string; detail: string }): MergeHoldInvalidError => ({
    code: "MERGE_HOLD_INVALID",
    message:
      `the merge hold at ${source} is not a hold document this build can read (${detail}) — a hold there cannot be ` +
      "ruled out, so every landing in this home is refused until it is repaired",
    source,
  }),
  revisionConflict: ({ expectedRevision }: { expectedRevision: number }): MergeHoldRevisionConflictError => ({
    code: "MERGE_HOLD_REVISION_CONFLICT",
    expectedRevision,
    message:
      `the merge hold moved while this run read it (expected revision ${String(expectedRevision)}) — another hold ` +
      "or release landed first; nothing was written, re-run to judge against what stands now",
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): MergeHoldStoreUnavailableError => ({
    code: "MERGE_HOLD_STORE_UNAVAILABLE",
    message:
      `the merge hold's store could not ${doing}: ${reason} — a hold cannot be ruled out, so no landing is ` +
      "allowed through until the store answers",
  }),
} as const;
