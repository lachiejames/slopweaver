/**
 * Why the console sync failure ledger (`ledger_line` `console-sync-failures`) could not be read: its one failure
 * union.
 *
 * The monitor branches on it only to keep a refusal from reading as "no failures": any of these is the reading's
 * blind spot, named on the card, and never a read of the retired file.
 */

/** The store could not be selected, reached or queried. */
export interface ConsoleSyncFailuresStoreUnavailableError {
  readonly code: "CONSOLE_SYNC_FAILURES_STORE_UNAVAILABLE";
  readonly message: string;
}

/** The retired ledger file would not read during the one-time import. */
export interface ConsoleSyncFailuresImportUnreadableError {
  readonly code: "CONSOLE_SYNC_FAILURES_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** The ledger refused a line as one it can never hold — empty, more than one physical line, or a taken key. */
export interface ConsoleSyncFailuresLineRefusedError {
  readonly code: "CONSOLE_SYNC_FAILURES_LINE_REFUSED";
  readonly message: string;
}

/** Every way the store-backed console sync failure ledger refuses. */
export type ConsoleSyncFailureStoreError =
  | ConsoleSyncFailuresImportUnreadableError
  | ConsoleSyncFailuresLineRefusedError
  | ConsoleSyncFailuresStoreUnavailableError;

/** The one factory for every {@link ConsoleSyncFailureStoreError}. */
export const ConsoleSyncFailureStoreErrors = {
  importUnreadable: ({
    source,
    detail,
  }: {
    source: string;
    detail: string;
  }): ConsoleSyncFailuresImportUnreadableError => ({
    code: "CONSOLE_SYNC_FAILURES_IMPORT_UNREADABLE",
    message:
      `the console sync failure ledger's one-time import could not read ${source} (${detail}) — repair or remove ` +
      "that file, then re-run; nothing was imported",
    source,
  }),
  lineRefused: ({ detail }: { detail: string }): ConsoleSyncFailuresLineRefusedError => ({
    code: "CONSOLE_SYNC_FAILURES_LINE_REFUSED",
    message: `the console sync failure ledger refused the line: ${detail}`,
  }),
  storeUnavailable: ({
    doing,
    reason,
  }: {
    doing: string;
    reason: string;
  }): ConsoleSyncFailuresStoreUnavailableError => ({
    code: "CONSOLE_SYNC_FAILURES_STORE_UNAVAILABLE",
    message: `the console sync failure ledger's store could not ${doing}: ${reason}`,
  }),
} as const;
