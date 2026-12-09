/**
 * Why the sync-run ledger (`ledger_line` `sync-runs`, one stream per run) could not be read or written — its one
 * failure union.
 *
 * The callers branch on it: the recorder counts any of them as a failed ledger write and carries on, and the
 * Automations reader says an outage or an unreadable import as an issue rather than reading it as "no runs".
 */

/** The store could not be selected, reached or queried. */
export interface SyncRunStoreUnavailableError {
  readonly code: "SYNC_RUN_STORE_UNAVAILABLE";
  readonly message: string;
}

/** A retired run file, or the listing of them, would not read during the one-time import. */
export interface SyncRunImportUnreadableError {
  readonly code: "SYNC_RUN_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** The ledger refused a row as one it can never hold — empty, more than one physical line, or a taken key. */
export interface SyncRunLineRefusedError {
  readonly code: "SYNC_RUN_LINE_REFUSED";
  readonly message: string;
}

/** Every way the store-backed sync-run ledger refuses. */
export type SyncRunStoreError = SyncRunImportUnreadableError | SyncRunLineRefusedError | SyncRunStoreUnavailableError;

/** The one factory for every {@link SyncRunStoreError}. */
export const SyncRunStoreErrors = {
  importUnreadable: ({ source, detail }: { source: string; detail: string }): SyncRunImportUnreadableError => ({
    code: "SYNC_RUN_IMPORT_UNREADABLE",
    message:
      `the sync-run ledger's one-time import could not read ${source} (${detail}) — repair or remove that file, ` +
      "then re-run; nothing was imported",
    source,
  }),
  lineRefused: ({ detail }: { detail: string }): SyncRunLineRefusedError => ({
    code: "SYNC_RUN_LINE_REFUSED",
    message: `the sync-run ledger refused the row: ${detail}`,
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): SyncRunStoreUnavailableError => ({
    code: "SYNC_RUN_STORE_UNAVAILABLE",
    message: `the sync-run ledger's store could not ${doing}: ${reason}`,
  }),
} as const;
