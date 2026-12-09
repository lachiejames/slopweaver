/**
 * The hand-step failures of the three small stores beside the register that moved into the store's
 * `singleton_register` table: the push lane's last pass (`hand-push-state`), the owner's snoozes (`hand-snoozes`) and
 * the owner's Later presses (`hand-later-presses`). Each names WHICH register failed, because a caller holding several
 * of them reports the one that refused.
 *
 * `./errors.ts` composes this sub-union with the posting, register and surface groups into the one `HandStepError`,
 * and spreads this factory into the one `HandStepErrors`. A new failure of one of those stores goes here.
 */

/** The three hand-step registers that are one `singleton_register` row each. */
export type HandStateRegisterId = "hand-push-state" | "hand-snoozes" | "hand-later-presses";

/** The store holding one of these registers could not be opened, read or written. Never an empty register. */
export interface HandStateStoreUnavailableError {
  readonly code: "HAND_STATE_STORE_UNAVAILABLE";
  readonly message: string;
  readonly register: HandStateRegisterId;
  /** Finishes "the store could not …". */
  readonly doing: string;
  readonly reason: string;
}

/** Another writer moved the register between this writer's read and its compare-and-set. Never retried here. */
export interface HandStateRevisionConflictError {
  readonly code: "HAND_STATE_REVISION_CONFLICT";
  readonly message: string;
  readonly register: HandStateRegisterId;
  /** The revision the writer read; 0 when it expected no row at all. */
  readonly expectedRevision: number;
}

/** The register's stored document is not one this build can read whole. */
export interface HandStateInvalidError {
  readonly code: "HAND_STATE_INVALID";
  readonly message: string;
  readonly register: HandStateRegisterId;
  readonly why: string;
}

/** Every failure of the three hand-step registers that are store rows. */
export type HandStateError = HandStateStoreUnavailableError | HandStateRevisionConflictError | HandStateInvalidError;

/** Constructors for {@link HandStateError}, spread into `HandStepErrors` by `./errors.ts`. */
export const HandStateErrors = {
  handStateStoreUnavailable: ({
    register,
    doing,
    reason,
  }: {
    register: HandStateRegisterId;
    doing: string;
    reason: string;
  }): HandStateStoreUnavailableError => ({
    code: "HAND_STATE_STORE_UNAVAILABLE",
    doing,
    message: `the store could not ${doing} for the ${register} register: ${reason} — refusing rather than reading it empty`,
    reason,
    register,
  }),
  handStateRevisionConflict: ({
    register,
    expectedRevision,
  }: {
    register: HandStateRegisterId;
    expectedRevision: number;
  }): HandStateRevisionConflictError => ({
    code: "HAND_STATE_REVISION_CONFLICT",
    expectedRevision,
    message:
      `the ${register} register moved after it was read at revision ${String(expectedRevision)}, so this write ` +
      "was refused rather than overwriting the one that landed first — read it again and decide again",
    register,
  }),
  handStateInvalid: ({ register, why }: { register: HandStateRegisterId; why: string }): HandStateInvalidError => ({
    code: "HAND_STATE_INVALID",
    message: `the ${register} register's stored document will not read: ${why} — refusing rather than reading it empty`,
    register,
    why,
  }),
} as const;
