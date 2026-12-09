/**
 * The typed failures corpus propagation authors: a record or batch the store could not reach, write or retire, a
 * stored one that is not the shape this build writes, a retired `live/recipe/propagation/` file the one-time import
 * could not read, and a confirmation naming a batch that is not open or a revision it cannot take.
 *
 * A union of its own per `.claude/rules/error-handling.md`, scoped to `./propagationStore.ts` and
 * `./propagationBatch.ts`. Every caller only displays one today — the resync's own output and `automation propagate`
 * — so `message` carries the whole sentence; `code` is what a caller would branch on.
 */

/** The store could not be opened or queried for a propagation register; nothing read the retired files instead. */
export interface PropagationStoreUnavailableError {
  readonly code: "PROPAGATION_STORE_UNAVAILABLE";
  readonly message: string;
  readonly reason: string;
}

/** A batch write lost its compare-and-set (or, for `BATCH_RETIRE_FAILED`, the retiring one did); never retried. */
export interface PropagationBatchConflictError {
  readonly code: "BATCH_REVISION_CONFLICT" | "BATCH_RETIRE_FAILED";
  readonly message: string;
  readonly batchId: string;
  readonly expectedRevision: number;
}

/** Opening a batch was refused because another pass is already open — the store holds at most one. */
export interface PropagationBatchAlreadyOpenError {
  readonly code: "BATCH_ALREADY_OPEN";
  readonly message: string;
  readonly batchId: string;
}

/** A retired propagation file the one-time import consults could not be read; nothing was imported. */
export interface PropagationImportUnreadableError {
  readonly code: "PROPAGATION_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** A stored record or batch was read and is not the shape this build writes; `reasons` is every problem found. */
export interface PropagationFileInvalidError {
  readonly code: "FILE_INVALID";
  readonly message: string;
  readonly path: string;
  readonly reasons: readonly string[];
}

/** `--through-revision` named a revision the batch cannot be confirmed through. */
export interface PropagationRevisionError {
  readonly code: "REVISION_NOT_POSITIVE" | "REVISION_AHEAD";
  readonly message: string;
  readonly through: number;
}

/** `--batch` named a pass that is not the one open — it was retired, and a later sync opened another. */
export interface PropagationBatchMismatchError {
  readonly code: "BATCH_MISMATCH";
  readonly message: string;
  readonly expected: string;
  readonly got: string;
}

/** Every failure corpus propagation authors. */
export type PropagationError =
  | PropagationBatchAlreadyOpenError
  | PropagationBatchConflictError
  | PropagationBatchMismatchError
  | PropagationFileInvalidError
  | PropagationImportUnreadableError
  | PropagationRevisionError
  | PropagationStoreUnavailableError;

/** How to raise one — the factory the real code calls, so a test built the same way catches a drift. */
export const PropagationErrors = {
  batchAlreadyOpen: ({ batchId }: { batchId: string }): PropagationBatchAlreadyOpenError => ({
    batchId,
    code: "BATCH_ALREADY_OPEN",
    message:
      `batch ${batchId} was not opened: another propagation pass is already open, and the store holds at most ` +
      "one — read `automation propagate --status`; the sync joins that pass on its next run",
  }),
  batchMismatch: ({ expected, got }: { expected: string; got: string }): PropagationBatchMismatchError => ({
    code: "BATCH_MISMATCH",
    expected,
    got,
    message: `batch ${got} is not the open pass — ${expected} is, opened by a sync your read never saw; read \`automation propagate --status\` again`,
  }),
  batchRetireFailed: ({
    batchId,
    expectedRevision,
  }: {
    batchId: string;
    expectedRevision: number;
  }): PropagationBatchConflictError => ({
    batchId,
    code: "BATCH_RETIRE_FAILED",
    expectedRevision,
    message:
      `could not retire the propagation batch ${batchId}: it moved under the retirement (expected revision ` +
      `${String(expectedRevision)}), so it stays open — read \`automation propagate --status\` again`,
  }),
  batchRevisionConflict: ({
    batchId,
    expectedRevision,
  }: {
    batchId: string;
    expectedRevision: number;
  }): PropagationBatchConflictError => ({
    batchId,
    code: "BATCH_REVISION_CONFLICT",
    expectedRevision,
    message:
      `the propagation batch ${batchId} moved under this write (expected revision ${String(expectedRevision)}); ` +
      "nothing was written and nothing is retried — read `automation propagate --status` again",
  }),
  fileInvalid: ({ path, reasons }: { path: string; reasons: readonly string[] }): PropagationFileInvalidError => ({
    code: "FILE_INVALID",
    message: `${path}: ${reasons.join("; ")}`,
    path,
    reasons,
  }),
  importUnreadable: ({ source, detail }: { source: string; detail: string }): PropagationImportUnreadableError => ({
    code: "PROPAGATION_IMPORT_UNREADABLE",
    message:
      `the retired ${source} could not be imported into the store (${detail}); nothing was imported — restore its ` +
      "permissions or move it aside, then run the verb again",
    source,
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): PropagationStoreUnavailableError => ({
    code: "PROPAGATION_STORE_UNAVAILABLE",
    message:
      `the store could not ${doing} for corpus propagation: ${reason} — nothing was read from or written to the ` +
      "retired files; run `slopweaver store status`",
    reason,
  }),
  revisionAhead: ({ through, revision }: { through: number; revision: number }): PropagationRevisionError => ({
    code: "REVISION_AHEAD",
    message: `revision ${String(through)} does not exist yet — the batch is at ${String(revision)}; read \`automation propagate --status\` again`,
    through,
  }),
  revisionNotPositive: ({ through }: { through: number }): PropagationRevisionError => ({
    code: "REVISION_NOT_POSITIVE",
    message: `--through-revision must be a positive whole number, not ${String(through)}`,
    through,
  }),
} as const;
