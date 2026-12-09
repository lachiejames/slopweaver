/**
 * Every way one cadence slot's row can refuse — the typed error union `./slotAttempt.ts` and `./slotLedger.ts`
 * answer with, and the factory that builds each variant. Split from `./slotAttempt.ts` along the seam
 * `.claude/rules/error-handling.md` names: a domain's errors sit in their own module beside the logic.
 */

/** A slot's row could not be read, or an attempt could not be taken. */
export interface SlotUnreadableError {
  readonly code: "SLOT_UNREADABLE";
  readonly message: string;
  readonly recipeId: string;
  /** What was wrong with the row, without the framing `message` adds. */
  readonly reason: string;
}

/** The token offered to settle an attempt is not the token that attempt was taken under. */
export interface SlotTokenMismatchError {
  readonly code: "SLOT_TOKEN_MISMATCH";
  readonly message: string;
  readonly recipeId: string;
}

/** Nothing holds this slot, so there is no attempt to settle. */
export interface SlotNotHeldError {
  readonly code: "SLOT_NOT_HELD";
  readonly message: string;
  readonly recipeId: string;
}

/** The slot's row could not be persisted, so the dispatcher must treat the attempt as unrecorded. */
export interface SlotNotWrittenError {
  readonly code: "SLOT_NOT_WRITTEN";
  readonly message: string;
  readonly recipeId: string;
}

/** The store holding the slot ledger could not be opened or queried; nothing was read from the retired files. */
export interface SlotStoreUnavailableError {
  readonly code: "SLOT_STORE_UNAVAILABLE";
  readonly message: string;
  readonly reason: string;
}

/**
 * Another writer moved, created or removed the slot's row between this caller's read and its write — the
 * compare-and-set refused, nothing was written, and nothing is retried.
 */
export interface SlotRevisionConflictError {
  readonly code: "SLOT_REVISION_CONFLICT";
  readonly message: string;
  readonly key: string;
  readonly expectedRevision: number;
}

/** The retired slot-attempt directory, or one file in it, would not read; nothing was imported. */
export interface SlotImportUnreadableError {
  readonly code: "SLOT_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
  readonly detail: string;
}

/** Every way one slot's row can refuse. */
export type RecipeSlotAttemptError =
  | SlotUnreadableError
  | SlotTokenMismatchError
  | SlotNotHeldError
  | SlotNotWrittenError
  | SlotStoreUnavailableError
  | SlotRevisionConflictError
  | SlotImportUnreadableError;

/**
 * Construct one {@link RecipeSlotAttemptError}. Tests build fixtures through these, never a hand-built
 * literal, so a factory that stops matching its own type reddens.
 *
 * @internal
 */
export const RecipeSlotAttemptErrors = {
  importUnreadable: ({
    source,
    detail,
  }: {
    readonly source: string;
    readonly detail: string;
  }): SlotImportUnreadableError => ({
    code: "SLOT_IMPORT_UNREADABLE",
    detail,
    message:
      `the retired slot ledger ${source} could not be imported into the store (${detail}) — nothing was imported, ` +
      "taken or run; repair or move the file aside, then run the verb again",
    source,
  }),
  revisionConflict: ({
    key,
    expectedRevision,
  }: {
    readonly key: string;
    readonly expectedRevision: number;
  }): SlotRevisionConflictError => ({
    code: "SLOT_REVISION_CONFLICT",
    expectedRevision,
    key,
    message:
      `slot row ${key} moved under this write — another writer took, settled or released it first (expected ` +
      `revision ${String(expectedRevision)}). Nothing was written, nothing ran under this attempt, and nothing is ` +
      "retried: read the slot again and re-judge",
  }),
  storeUnavailable: ({
    doing,
    reason,
  }: {
    readonly doing: string;
    readonly reason: string;
  }): SlotStoreUnavailableError => ({
    code: "SLOT_STORE_UNAVAILABLE",
    message:
      `the store could not ${doing} for the slot ledger: ${reason} — nothing was taken, settled or released, ` +
      "and no retired slot file was read in its place; run `slopweaver store status`",
    reason,
  }),
  notHeld: ({ recipeId, slotIso }: { readonly recipeId: string; readonly slotIso: string }): SlotNotHeldError => ({
    code: "SLOT_NOT_HELD",
    message:
      `recipe '${recipeId}' slot ${slotIso} is not held, so there is nothing to settle — the attempt was ` +
      "never taken, or its row was removed while it ran",
    recipeId,
  }),
  notWritten: ({
    recipeId,
    slotIso,
    reason,
  }: {
    readonly recipeId: string;
    readonly slotIso: string;
    readonly reason: string;
  }): SlotNotWrittenError => ({
    code: "SLOT_NOT_WRITTEN",
    message: `recipe '${recipeId}' slot ${slotIso} could not be written: ${reason}`,
    recipeId,
  }),
  tokenMismatch: ({
    recipeId,
    slotIso,
    holder,
  }: {
    readonly recipeId: string;
    readonly slotIso: string;
    readonly holder: string;
  }): SlotTokenMismatchError => ({
    code: "SLOT_TOKEN_MISMATCH",
    message:
      `recipe '${recipeId}' slot ${slotIso} is held by ${holder} under a different token — this attempt's ` +
      "lease expired and a successor took the slot. Nothing was settled and nothing was stamped",
    recipeId,
  }),
  unreadable: ({
    recipeId,
    slotIso,
    reason,
  }: {
    readonly recipeId: string;
    readonly slotIso: string;
    readonly reason: string;
  }): SlotUnreadableError => ({
    code: "SLOT_UNREADABLE",
    message:
      `recipe '${recipeId}' slot ${slotIso} has a row this build cannot read (${reason}) — refusing rather ` +
      "than treating it as never attempted, which would run the slot a second time",
    reason,
    recipeId,
  }),
} as const;
