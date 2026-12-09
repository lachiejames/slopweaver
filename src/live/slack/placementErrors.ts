/**
 * The failures of the placement journal, the `slack-placements` ledger. The store plumbing owns no failure type; these
 * factories are what it is handed.
 */

/** The store could not be selected, reached or queried. */
export interface PlacementJournalStoreUnavailableError {
  readonly code: "PLACEMENT_JOURNAL_STORE_UNAVAILABLE";
  readonly message: string;
}

/** The journal's old file would not import. */
export interface PlacementJournalImportUnreadableError {
  readonly code: "PLACEMENT_JOURNAL_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** The ledger refused a row that is not one physical line, or an append that named a key already taken. */
export interface PlacementJournalRowRefusedError {
  readonly code: "PLACEMENT_JOURNAL_ROW_REFUSED";
  readonly message: string;
}

export type PlacementJournalError =
  PlacementJournalStoreUnavailableError | PlacementJournalImportUnreadableError | PlacementJournalRowRefusedError;

/** The factories the placement journal's port is built with. */
export const PlacementJournalErrors = {
  importUnreadable: ({
    detail,
    source,
  }: {
    detail: string;
    source: string;
  }): PlacementJournalImportUnreadableError => ({
    code: "PLACEMENT_JOURNAL_IMPORT_UNREADABLE",
    message: `the placement journal's old file ${source} could not be imported: ${detail}`,
    source,
  }),
  rowRefused: ({ detail }: { detail: string }): PlacementJournalRowRefusedError => ({
    code: "PLACEMENT_JOURNAL_ROW_REFUSED",
    message: `the placement journal refused a row: ${detail}`,
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): PlacementJournalStoreUnavailableError => ({
    code: "PLACEMENT_JOURNAL_STORE_UNAVAILABLE",
    message: `the placement journal's store could not ${doing}: ${reason}`,
  }),
} as const;
