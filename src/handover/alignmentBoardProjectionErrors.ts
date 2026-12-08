/**
 * The typed failures of reading or writing the Alignment board projection (`./alignmentBoardProjection.ts`), whose
 * authority is the store's `alignment-board-projection` row (`./alignmentBoardProjectionStore.ts`).
 *
 * Its own union, per `.claude/rules/error-handling.md`: a caller branches on these to decide whether the cache is
 * simply not there yet (a first run), is there and broken, or could not be reached or written. `handover
 * alignment-board` rebuilds from the board on every read failure and `handover list` only warns on a write failure,
 * so none of them is ever read as an empty board.
 *
 * `source` names where the failure came from: the store row, or the retired home file its one-time import reads.
 *
 * Pure: every factory takes already-read values.
 */

/** What a failure about the store row names as its source — never a filesystem path. */
export const ALIGNMENT_BOARD_STORE_SOURCE = "the store's alignment-board-projection row";

/** No row in the store, and no retired file to import — a first run, or a home no whole board has refreshed. */
export interface AlignmentBoardMissingError {
  readonly code: "ALIGNMENT_BOARD_MISSING";
  readonly message: string;
  readonly source: string;
}

/** The retired home file is there and the filesystem would not hand it over. */
export interface AlignmentBoardUnreadableError {
  readonly code: "ALIGNMENT_BOARD_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** The row or the retired file is not a projection this build reads — not JSON, another version, or one bad row. */
export interface AlignmentBoardInvalidError {
  readonly code: "ALIGNMENT_BOARD_INVALID";
  readonly message: string;
  readonly source: string;
}

/** The store could not be selected, reached or queried. Never answered from the retired file. */
export interface AlignmentBoardStoreUnavailableError {
  readonly code: "ALIGNMENT_BOARD_STORE_UNAVAILABLE";
  readonly message: string;
  readonly source: string;
}

/** Another writer replaced the row between this writer's read and its compare-and-set. Never retried. */
export interface AlignmentBoardRevisionConflictError {
  readonly code: "ALIGNMENT_BOARD_REVISION_CONFLICT";
  readonly message: string;
  readonly source: string;
  /** The revision this writer pinned to; 0 when it expected no row at all. */
  readonly expectedRevision: number;
}

/** Every way reading or writing the Alignment board projection can fail. */
export type AlignmentBoardProjectionError =
  | AlignmentBoardMissingError
  | AlignmentBoardUnreadableError
  | AlignmentBoardInvalidError
  | AlignmentBoardStoreUnavailableError
  | AlignmentBoardRevisionConflictError;

/** The one place an `AlignmentBoardProjectionError` is constructed, so a test builds what the real code builds. */
export const AlignmentBoardProjectionErrors = {
  invalid: ({ source, detail }: { source: string; detail: string }): AlignmentBoardInvalidError => ({
    code: "ALIGNMENT_BOARD_INVALID",
    message: `the Alignment board projection in ${source} will not read (${detail})`,
    source,
  }),
  missing: (): AlignmentBoardMissingError => ({
    code: "ALIGNMENT_BOARD_MISSING",
    message: "no Alignment board projection in the store yet",
    source: ALIGNMENT_BOARD_STORE_SOURCE,
  }),
  revisionConflict: ({ expectedRevision }: { expectedRevision: number }): AlignmentBoardRevisionConflictError => ({
    code: "ALIGNMENT_BOARD_REVISION_CONFLICT",
    expectedRevision,
    message:
      `another board read replaced the Alignment board projection first (this write expected revision ` +
      `${String(expectedRevision)}); its whole board stands`,
    source: ALIGNMENT_BOARD_STORE_SOURCE,
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): AlignmentBoardStoreUnavailableError => ({
    code: "ALIGNMENT_BOARD_STORE_UNAVAILABLE",
    message: `the store could not ${doing} for the Alignment board projection: ${reason}`,
    source: ALIGNMENT_BOARD_STORE_SOURCE,
  }),
  unreadable: ({ source, detail }: { source: string; detail: string }): AlignmentBoardUnreadableError => ({
    code: "ALIGNMENT_BOARD_UNREADABLE",
    message: `could not read the retired Alignment board projection at ${source}: ${detail}`,
    source,
  }),
} as const;
