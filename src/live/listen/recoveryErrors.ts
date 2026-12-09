/**
 * Typed domain errors for the scheduled recovery sweep — see `.claude/rules/error-handling.md` for the shape.
 *
 * Two independent unions, neither sharing a base type with the other or with `./errors.ts`'s: the sweep's
 * pure window math, and its durable cadence state's schema and I/O.
 */

// ---------------------------------------------------------------------------------------------------------
// RecoveryWindowError — the scheduled sweep's pure cadence/window math (`recoverSchedule.ts`).
// ---------------------------------------------------------------------------------------------------------

/** A Slack decimal `ts` string will not parse as `epochSeconds.micros`. */
export interface NotSlackTsError {
  readonly code: "NOT_SLACK_TS";
  readonly message: string;
  readonly ts: string;
}

/** A Slack decimal `ts` is already the epoch — no earlier timestamp to derive as its predecessor. */
export interface AtEpochError {
  readonly code: "AT_EPOCH";
  readonly message: string;
  readonly ts: string;
}

/** The bootstrap `--since` will not parse as an ISO-8601 instant. */
export interface InvalidSinceError {
  readonly code: "INVALID_SINCE";
  readonly message: string;
  readonly since: string;
}

/** The bootstrap `--since` is not before the current instant. */
export interface SinceNotBeforeNowError {
  readonly code: "SINCE_NOT_BEFORE_NOW";
  readonly message: string;
  readonly since: string;
  readonly untilIso: string;
}

/** The durably stored watermark will not parse as a Slack decimal timestamp. */
export interface MalformedWatermarkError {
  readonly code: "MALFORMED_WATERMARK";
  readonly message: string;
  readonly watermark: string;
}

/** The durably stored watermark is not before the current instant. */
export interface WatermarkNotBeforeNowError {
  readonly code: "WATERMARK_NOT_BEFORE_NOW";
  readonly message: string;
  readonly watermark: string;
  readonly untilIso: string;
}

/** Every failure {@link ../listen/recoverSchedule.recoveryWindow} (and its `predecessorSlackTs` helper) can produce. */
export type RecoveryWindowError =
  | NotSlackTsError
  | AtEpochError
  | InvalidSinceError
  | SinceNotBeforeNowError
  | MalformedWatermarkError
  | WatermarkNotBeforeNowError;

/** Factories for every {@link RecoveryWindowError} variant. */
export const RecoveryWindowErrors = {
  /** @returns an {@link AtEpochError} naming the timestamp */
  atEpoch: ({ ts }: { ts: string }): AtEpochError => ({
    code: "AT_EPOCH",
    message: `"${ts}" is already the epoch — no earlier timestamp to derive`,
    ts,
  }),

  /** @returns an {@link InvalidSinceError} naming the rejected `--since` value */
  invalidSince: ({ since }: { since: string }): InvalidSinceError => ({
    code: "INVALID_SINCE",
    message: `bootstrap --since "${since}" is not a valid ISO-8601 instant`,
    since,
  }),

  /** @returns a {@link MalformedWatermarkError} naming the stored watermark */
  malformedWatermark: ({ watermark }: { watermark: string }): MalformedWatermarkError => ({
    code: "MALFORMED_WATERMARK",
    message: `the stored watermark "${watermark}" is not a Slack decimal timestamp`,
    watermark,
  }),

  /** @returns a {@link NotSlackTsError} naming the rejected timestamp */
  notSlackTs: ({ ts }: { ts: string }): NotSlackTsError => ({
    code: "NOT_SLACK_TS",
    message: `"${ts}" is not a Slack decimal timestamp (epochSeconds.micros)`,
    ts,
  }),

  /** @returns a {@link SinceNotBeforeNowError} naming both the rejected `--since` and the current instant */
  sinceNotBeforeNow: ({ since, untilIso }: { since: string; untilIso: string }): SinceNotBeforeNowError => ({
    code: "SINCE_NOT_BEFORE_NOW",
    message: `bootstrap --since "${since}" is not before now (${untilIso})`,
    since,
    untilIso,
  }),

  /** @returns a {@link WatermarkNotBeforeNowError} naming both the stored watermark and the current instant */
  watermarkNotBeforeNow: ({
    watermark,
    untilIso,
  }: {
    watermark: string;
    untilIso: string;
  }): WatermarkNotBeforeNowError => ({
    code: "WATERMARK_NOT_BEFORE_NOW",
    message: `the stored watermark "${watermark}" is not before now (${untilIso})`,
    untilIso,
    watermark,
  }),
} as const;

// ---------------------------------------------------------------------------------------------------------
// RecoverySweepStateError — the durable cadence file's schema and I/O (`recoverSchedule.ts` + `recoverScheduleStore.ts`).
// ---------------------------------------------------------------------------------------------------------

/** The decoded JSON value was not an object at all. */
export interface SweepStateNotAnObjectError {
  readonly code: "SWEEP_STATE_NOT_AN_OBJECT";
  readonly message: string;
}

/** The state file's `version` field was not the one supported version. */
export interface SweepStateUnsupportedVersionError {
  readonly code: "SWEEP_STATE_UNSUPPORTED_VERSION";
  readonly message: string;
  readonly foundVersion: unknown;
}

/** The state file's `nextDueAtIso` field was not a valid ISO-8601 instant. */
export interface SweepStateInvalidNextDueAtError {
  readonly code: "SWEEP_STATE_INVALID_NEXT_DUE_AT";
  readonly message: string;
  readonly value: unknown;
}

/** The state file's `completedThroughTs` field, when present, was not a Slack decimal timestamp. */
export interface SweepStateInvalidCompletedThroughError {
  readonly code: "SWEEP_STATE_INVALID_COMPLETED_THROUGH";
  readonly message: string;
  readonly value: unknown;
}

/** A V2 state file's `threadCheckpoints` field was not a well-formed `RecoveryThreadCheckpoints` map. */
export interface SweepStateInvalidThreadCheckpointsError {
  readonly code: "SWEEP_STATE_INVALID_THREAD_CHECKPOINTS";
  readonly message: string;
  readonly value: unknown;
}

/** The state file exists but could not be read (a permissions fault, a race, anything but ENOENT). */
export interface SweepStateUnreadableError {
  readonly code: "SWEEP_STATE_UNREADABLE";
  readonly message: string;
  readonly path: string;
  readonly cause?: unknown;
}

/** The state file's bytes are not valid JSON — never silently treated as "never swept". */
export interface SweepStateMalformedJsonError {
  readonly code: "SWEEP_STATE_MALFORMED_JSON";
  readonly message: string;
  readonly path: string;
}

/** Writing the state file failed (a permissions fault, a full disk, a race on the temp-file rename). */
export interface SweepStateWriteFailedError {
  readonly code: "SWEEP_STATE_WRITE_FAILED";
  readonly message: string;
  readonly path: string;
  readonly cause?: unknown;
}

/** The `slack-recovery-sweep` register could not be selected, reached or queried. */
export interface SweepStateStoreUnavailableError {
  readonly code: "SWEEP_STATE_STORE_UNAVAILABLE";
  readonly message: string;
}

/** Another writer moved the cadence row first; the write was refused and is not retried. */
export interface SweepStateRevisionConflictError {
  readonly code: "SWEEP_STATE_REVISION_CONFLICT";
  readonly message: string;
  readonly expectedRevision: number;
}

/**
 * Every failure {@link ../listen/recoverSchedule.parseRecoverySweepState} and
 * {@link ../listen/recoverScheduleStore.recoverySweepPort}'s read and write can produce.
 */
export type RecoverySweepStateError =
  | SweepStateStoreUnavailableError
  | SweepStateRevisionConflictError
  | SweepStateNotAnObjectError
  | SweepStateUnsupportedVersionError
  | SweepStateInvalidNextDueAtError
  | SweepStateInvalidCompletedThroughError
  | SweepStateInvalidThreadCheckpointsError
  | SweepStateUnreadableError
  | SweepStateMalformedJsonError
  | SweepStateWriteFailedError;

/** Factories for every {@link RecoverySweepStateError} variant. */
export const RecoverySweepStateErrors = {
  /** @returns a {@link SweepStateInvalidCompletedThroughError} carrying the rejected value */
  invalidCompletedThrough: ({ value }: { value: unknown }): SweepStateInvalidCompletedThroughError => ({
    code: "SWEEP_STATE_INVALID_COMPLETED_THROUGH",
    message: `recovery sweep state's completedThroughTs ${JSON.stringify(value)} is not a Slack decimal timestamp`,
    value,
  }),

  /** @returns a {@link SweepStateInvalidThreadCheckpointsError} carrying the rejected value */
  invalidThreadCheckpoints: ({ value }: { value: unknown }): SweepStateInvalidThreadCheckpointsError => ({
    code: "SWEEP_STATE_INVALID_THREAD_CHECKPOINTS",
    message: `recovery sweep state's threadCheckpoints ${JSON.stringify(value)} is not a well-formed checkpoint map`,
    value,
  }),

  /** @returns a {@link SweepStateInvalidNextDueAtError} carrying the rejected value */
  invalidNextDueAt: ({ value }: { value: unknown }): SweepStateInvalidNextDueAtError => ({
    code: "SWEEP_STATE_INVALID_NEXT_DUE_AT",
    message: `recovery sweep state's nextDueAtIso ${JSON.stringify(value)} is not a valid ISO-8601 instant`,
    value,
  }),

  /** @returns a {@link SweepStateMalformedJsonError} naming the unreadable path */
  malformedJson: ({ path }: { path: string }): SweepStateMalformedJsonError => ({
    code: "SWEEP_STATE_MALFORMED_JSON",
    message: `recovery sweep state at ${path} is not valid JSON — refusing to treat a corrupt file as absent`,
    path,
  }),

  /** @returns a {@link SweepStateNotAnObjectError} */
  notAnObject: (): SweepStateNotAnObjectError => ({
    code: "SWEEP_STATE_NOT_AN_OBJECT",
    message: "recovery sweep state is not a JSON object",
  }),

  /** @returns a {@link SweepStateUnreadableError} wrapping the underlying I/O failure */
  unreadable: ({ path, cause }: { path: string; cause: unknown }): SweepStateUnreadableError => ({
    code: "SWEEP_STATE_UNREADABLE",
    message: `recovery sweep state at ${path} could not be read (${String(cause)})`,
    path,
    ...(cause === undefined ? {} : { cause }),
  }),

  /** @returns a {@link SweepStateRevisionConflictError} for a write whose pinned revision was no longer current */
  revisionConflict: ({ expectedRevision }: { expectedRevision: number }): SweepStateRevisionConflictError => ({
    code: "SWEEP_STATE_REVISION_CONFLICT",
    expectedRevision,
    message:
      `the recovery sweep's cadence row moved past revision ${String(expectedRevision)} while this sweep ran, ` +
      "so its write was refused rather than overwriting the other sweep's",
  }),

  /** @returns a {@link SweepStateStoreUnavailableError} for a store that could not be reached */
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): SweepStateStoreUnavailableError => ({
    code: "SWEEP_STATE_STORE_UNAVAILABLE",
    message: `the recovery sweep's store could not ${doing}: ${reason}`,
  }),

  /** @returns a {@link SweepStateUnsupportedVersionError} carrying the rejected version */
  unsupportedVersion: ({ foundVersion }: { foundVersion: unknown }): SweepStateUnsupportedVersionError => ({
    code: "SWEEP_STATE_UNSUPPORTED_VERSION",
    foundVersion,
    message: `recovery sweep state has unsupported version ${JSON.stringify(foundVersion)}, expected 1 or 2`,
  }),

  /**
   * @returns a {@link SweepStateWriteFailedError} — the underlying error's own message when it is a real
   *   `Error`, or a generic fallback naming the path, exactly matching the pre-existing write failure's
   *   own message selection
   */
  writeFailed: ({ path, cause }: { path: string; cause: unknown }): SweepStateWriteFailedError => ({
    cause,
    code: "SWEEP_STATE_WRITE_FAILED",
    message: cause instanceof Error ? cause.message : `failed to write recovery sweep state ${path}`,
    path,
  }),
} as const;
