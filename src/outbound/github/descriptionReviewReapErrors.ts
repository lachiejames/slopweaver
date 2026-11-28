/**
 * How releasing a spent description-review preparation, or its packet's snapshot pool, can stop.
 *
 * One union for this bounded module, per `.claude/rules/error-handling.md`: `github pr review-reap` and the release
 * `github pr review-record` makes once its receipt is stored both report through it. A pool removal's own failure
 * stays a `SnapshotPoolReclaimError` and is carried here by its code and message, never re-worded.
 */

/** The store or the pools directory could not be read whole, so nothing was decided. */
export interface ReapScanFailedError {
  readonly code: "REAP_SCAN_FAILED";
  readonly message: string;
}

/** A receipt names a preparation whose record does not match it, so which one owns the packet is not known. */
export interface ReapReceiptMismatchError {
  readonly code: "REAP_RECEIPT_MISMATCH";
  readonly message: string;
  readonly preparationId: string;
}

/** A packet's pool could not be removed, so its preparation was kept to deregister through later. */
export interface ReapPoolBlockedError {
  readonly code: "REAP_POOL_BLOCKED";
  readonly message: string;
  readonly preparationId: string;
}

/** Renaming or removing a preparation directory failed. */
export interface ReapPreparationRemoveFailedError {
  readonly code: "REAP_PREPARATION_REMOVE_FAILED";
  readonly message: string;
  readonly preparationId: string;
}

/** A snapshot pool keyed to the preparation's packet appeared before it was removed, so it was put back. */
export interface ReapPoolAppearedError {
  readonly code: "REAP_POOL_APPEARED";
  readonly message: string;
  readonly preparationId: string;
}

/**
 * A tree registered against the preparation's packet was there, or a registration could not be read, after the
 * rename aside, so it was put back: a review may still read it.
 */
export interface ReapTreeRegisteredError {
  readonly code: "REAP_TREE_REGISTERED";
  readonly message: string;
  readonly preparationId: string;
}

/** A preparation stopped after its rename aside — a put-back that could not run, or a later step that threw. */
export interface ReapLeftAsideError {
  readonly code: "REAP_LEFT_ASIDE";
  readonly message: string;
  readonly preparationId: string;
  readonly trash: string;
}

/** After removal, the preparation directory or its renamed copy is still there. */
export interface ReapWitnessFailedError {
  readonly code: "REAP_WITNESS_FAILED";
  readonly message: string;
  readonly preparationId: string;
}

/** The preparation is gone but its reclaim-ledger row could not be written. */
export interface ReapLedgerFailedError {
  readonly code: "REAP_LEDGER_FAILED";
  readonly message: string;
  readonly preparationId: string;
}

/** Every way the reap, or one recorded review's release, can stop. */
export type DescriptionReviewReapError =
  | ReapScanFailedError
  | ReapReceiptMismatchError
  | ReapPoolBlockedError
  | ReapPreparationRemoveFailedError
  | ReapPoolAppearedError
  | ReapTreeRegisteredError
  | ReapLeftAsideError
  | ReapWitnessFailedError
  | ReapLedgerFailedError;

/** Factories for {@link DescriptionReviewReapError}, so every message is worded once. */
export const DescriptionReviewReapErrors = {
  leftAside: ({
    preparationId,
    trash,
    detail,
  }: {
    preparationId: string;
    trash: string;
    detail: string;
  }): ReapLeftAsideError => ({
    code: "REAP_LEFT_ASIDE",
    message: `preparation ${preparationId} was stopped after its rename and is left at ${trash} (${detail}); every later count keeps it`,
    preparationId,
    trash,
  }),
  ledgerFailed: ({ preparationId, detail }: { preparationId: string; detail: string }): ReapLedgerFailedError => ({
    code: "REAP_LEDGER_FAILED",
    message: `preparation ${preparationId} was removed but its reclaim-ledger row could not be written (${detail})`,
    preparationId,
  }),
  poolBlocked: ({
    preparationId,
    code,
    detail,
  }: {
    preparationId: string;
    code: string;
    detail: string;
  }): ReapPoolBlockedError => ({
    code: "REAP_POOL_BLOCKED",
    message: `preparation ${preparationId} was kept because its snapshot pool was not removed (${code}: ${detail})`,
    preparationId,
  }),
  poolAppeared: ({ preparationId }: { preparationId: string }): ReapPoolAppearedError => ({
    code: "REAP_POOL_APPEARED",
    message: `preparation ${preparationId} was put back: a snapshot pool keyed to its packet appeared before removal`,
    preparationId,
  }),
  treeRegistered: ({ preparationId }: { preparationId: string }): ReapTreeRegisteredError => ({
    code: "REAP_TREE_REGISTERED",
    message: `preparation ${preparationId} was put back: a tree registered against its packet is still there, or a registration could not be read`,
    preparationId,
  }),
  preparationRemoveFailed: ({
    preparationId,
    detail,
  }: {
    preparationId: string;
    detail: string;
  }): ReapPreparationRemoveFailedError => ({
    code: "REAP_PREPARATION_REMOVE_FAILED",
    message: `preparation ${preparationId} could not be removed (${detail})`,
    preparationId,
  }),
  receiptMismatch: ({
    preparationId,
    detail,
  }: {
    preparationId: string;
    detail: string;
  }): ReapReceiptMismatchError => ({
    code: "REAP_RECEIPT_MISMATCH",
    message: `nothing was removed: preparation ${preparationId} ${detail}`,
    preparationId,
  }),
  scanFailed: ({ detail }: { detail: string }): ReapScanFailedError => ({
    code: "REAP_SCAN_FAILED",
    message: `nothing was removed: ${detail}`,
  }),
  witnessFailed: ({ preparationId, detail }: { preparationId: string; detail: string }): ReapWitnessFailedError => ({
    code: "REAP_WITNESS_FAILED",
    message: `preparation ${preparationId}'s removal witness failed: ${detail}`,
    preparationId,
  }),
} as const;
