/**
 * Typed domain errors for listener supervision — see `.claude/rules/error-handling.md` for the shape.
 *
 * Two independent unions, one per bounded concern: reading/writing the durable supervision state
 * ({@link ListenerStateError}), and planning an arm ({@link ListenerArmError}). They share no base type,
 * matching the four unions already in `../errors.ts`.
 *
 * The second union has exactly one variant, and that is the shape rather than an unfinished one: planning an
 * arm STARTS nothing (see `./arm.ts`), so the only way it can fail is by finding a live listener already
 * registered. It stays a union because a caller branches on `code` to tell it apart from a state-read
 * failure, which is a genuinely different outcome with a genuinely different fix.
 *
 * The state union deliberately keeps `unreadable` apart from `malformed` and from a missing file, the same
 * three-outcome split `recoverScheduleStore.ts` documents: a supervisor that cannot tell "never armed" from
 * "the pidfile is corrupt" will happily start a SECOND listener beside a live one, and Slack load-balances a
 * tag across two Socket Mode connections — only one of which answers.
 */

/** The supervision state file exists but could not be read — a real I/O fault, never "never armed". */
export interface ListenerStateUnreadableError {
  readonly code: "LISTENER_STATE_UNREADABLE";
  readonly message: string;
  readonly path: string;
  readonly cause?: unknown;
}

/** The supervision state file is not parseable JSON. */
export interface ListenerStateMalformedJsonError {
  readonly code: "LISTENER_STATE_MALFORMED_JSON";
  readonly message: string;
  readonly path: string;
}

/** The decoded value does not match the arm-record schema. */
export interface ListenerStateInvalidError {
  readonly code: "LISTENER_STATE_INVALID";
  readonly message: string;
  readonly field: string;
}

/** Writing the supervision state failed. */
export interface ListenerStateWriteFailedError {
  readonly code: "LISTENER_STATE_WRITE_FAILED";
  readonly message: string;
  readonly path: string;
  readonly cause?: unknown;
}

/** The home's runtime directory, where the arm record, heartbeat and logs live, could not be made or trusted. */
export interface ListenerStateRuntimeUnavailableError {
  readonly code: "LISTENER_STATE_RUNTIME_UNAVAILABLE";
  readonly message: string;
}

/** The store could not be selected, reached or queried for the arm journal or the connection reading. */
export interface ListenerStateStoreUnavailableError {
  readonly code: "LISTENER_STATE_STORE_UNAVAILABLE";
  readonly message: string;
  readonly reason: string;
}

/** A retired listener file, or the listing of them, would not read; it was never imported. */
export interface ListenerStateImportUnreadableError {
  readonly code: "LISTENER_STATE_IMPORT_UNREADABLE";
  readonly message: string;
  readonly source: string;
}

/** Another listener moved the connection reading between this one's read and its write. */
export interface ListenerStateRevisionConflictError {
  readonly code: "LISTENER_STATE_REVISION_CONFLICT";
  readonly message: string;
  readonly expectedRevision: number;
}

/** The store could not take a captured tag; the capture handler narrates it and carries on. */
export interface ListenerCaptureStoreUnavailableError {
  readonly code: "LISTENER_CAPTURE_STORE_UNAVAILABLE";
  readonly message: string;
  readonly reason: string;
}

/** Every failure the supervision state store can produce. */
export type ListenerStateError =
  | ListenerStateRuntimeUnavailableError
  | ListenerStateUnreadableError
  | ListenerStateMalformedJsonError
  | ListenerStateInvalidError
  | ListenerStateWriteFailedError
  | ListenerStateStoreUnavailableError
  | ListenerStateImportUnreadableError
  | ListenerStateRevisionConflictError
  | ListenerCaptureStoreUnavailableError;

/** Factories for every {@link ListenerStateError} variant. */
export const ListenerStateErrors = {
  /** @returns a {@link ListenerStateInvalidError} naming the field that did not match */
  invalid: ({ field, found }: { field: string; found: unknown }): ListenerStateInvalidError => ({
    code: "LISTENER_STATE_INVALID",
    field,
    message: `listener supervision state field "${field}" is invalid: ${JSON.stringify(found)}`,
  }),
  /** @returns a {@link ListenerStateMalformedJsonError} naming the unparseable file */
  malformedJson: ({ path }: { path: string }): ListenerStateMalformedJsonError => ({
    code: "LISTENER_STATE_MALFORMED_JSON",
    message: `listener supervision state at ${path} is not parseable JSON; refusing rather than treating it as unarmed`,
    path,
  }),
  /** @returns a {@link ListenerCaptureStoreUnavailableError} for a captured tag the store would not take */
  captureStoreUnavailable: ({ reason }: { reason: string }): ListenerCaptureStoreUnavailableError => ({
    code: "LISTENER_CAPTURE_STORE_UNAVAILABLE",
    message: `the listener's captured-tag ledger could not take the line: ${reason}`,
    reason,
  }),
  /** @returns a {@link ListenerStateImportUnreadableError} naming the retired file that would not read */
  importUnreadable: ({ source, detail }: { source: string; detail: string }): ListenerStateImportUnreadableError => ({
    code: "LISTENER_STATE_IMPORT_UNREADABLE",
    message: `the retired listener file ${source} would not read, so it was not imported: ${detail}`,
    source,
  }),
  /** @returns a {@link ListenerStateRevisionConflictError}: another listener wrote the reading first */
  revisionConflict: ({ expectedRevision }: { expectedRevision: number }): ListenerStateRevisionConflictError => ({
    code: "LISTENER_STATE_REVISION_CONFLICT",
    expectedRevision,
    message: `the connection reading moved from revision ${String(expectedRevision)}: another listener wrote it first`,
  }),
  /** @returns a {@link ListenerStateStoreUnavailableError} for the arm journal or the connection reading */
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): ListenerStateStoreUnavailableError => ({
    code: "LISTENER_STATE_STORE_UNAVAILABLE",
    message: `the store could not ${doing} (listener supervision state): ${reason}`,
    reason,
  }),
  /** @returns a {@link ListenerStateRuntimeUnavailableError} carrying why the runtime directory could not be used */
  runtimeUnavailable: ({ message }: { message: string }): ListenerStateRuntimeUnavailableError => ({
    code: "LISTENER_STATE_RUNTIME_UNAVAILABLE",
    message: `listener supervision state cannot be kept: ${message}`,
  }),
  /** @returns a {@link ListenerStateUnreadableError} carrying the underlying I/O cause */
  unreadable: ({ path, cause }: { path: string; cause: unknown }): ListenerStateUnreadableError => ({
    cause,
    code: "LISTENER_STATE_UNREADABLE",
    message: `listener supervision state at ${path} could not be read`,
    path,
  }),
  /** @returns a {@link ListenerStateWriteFailedError} carrying the underlying I/O cause */
  writeFailed: ({ path, cause }: { path: string; cause: unknown }): ListenerStateWriteFailedError => ({
    cause,
    code: "LISTENER_STATE_WRITE_FAILED",
    message: `listener supervision state at ${path} could not be written`,
    path,
  }),
} as const;

/** An arm was refused because a live listener is already registered. */
export interface ListenerAlreadyArmedError {
  readonly code: "LISTENER_ALREADY_ARMED";
  readonly message: string;
  readonly pid: number;
  readonly armId: string;
}

/** Every failure planning an arm can produce — exactly one, because planning starts nothing. */
export type ListenerArmError = ListenerAlreadyArmedError;

/** Factories for every {@link ListenerArmError} variant. */
export const ListenerArmErrors = {
  /** @returns a {@link ListenerAlreadyArmedError} naming the live arm that blocked this one */
  alreadyArmed: ({ armId, pid }: { armId: string; pid: number }): ListenerAlreadyArmedError => ({
    armId,
    code: "LISTENER_ALREADY_ARMED",
    message:
      `listener arm ${armId} is already live at pid ${String(pid)} — refusing to arm a second one; ` +
      "Slack load-balances a tag across two Socket Mode connections and only one would answer",
    pid,
  }),
} as const;
