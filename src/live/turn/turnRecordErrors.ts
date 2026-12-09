/**
 * The failures of the turn lane's per-ask RECORDS — the dispatch record, the turn marker, the worker session, the
 * checkpoints, the review, the detective waves, the progress log and the turn journal — now that each is a store row
 * (`./ports.ts`) rather than a file under `live/slack/`.
 *
 * A union of its own beside `./turnErrors.ts`, which carries no store failure: these are the refusals the store
 * plumbing (`src/store/keyedRegister.ts`, `src/store/ledgerRegister.ts`) reports, built here so a turn refusal stays a
 * turn refusal (`.claude/rules/error-handling.md`). A caller branches on them: an outage refuses the act, a conflict
 * means another process moved the record first.
 */
import type { AskLedgerError } from "../ask/errors.js";

/** The per-key registers and the ledgers the turn records sit in. */
export type TurnRecordRegister =
  | "slack-checkpoint-drafts"
  | "slack-checkpoint-log"
  | "slack-detective-waves"
  | "slack-dispatches"
  | "slack-progress"
  | "slack-review-packets"
  | "slack-review-records"
  | "slack-review-verdicts"
  | "slack-reviewed-answers"
  | "slack-turn-journal"
  | "slack-turn-markers"
  | "slack-worker-sessions";

/** The store could not be selected, reached or queried. Never answered from a file. */
export interface TurnStoreUnavailableError {
  readonly code: "TURN_STORE_UNAVAILABLE";
  readonly message: string;
  readonly register: TurnRecordRegister;
}

/** One stored record will not decode, or a write handed the store something it can never hold. */
export interface TurnRecordInvalidError {
  readonly code: "TURN_RECORD_INVALID";
  readonly message: string;
  readonly register: TurnRecordRegister;
  readonly key: string;
  readonly detail: string;
}

/** A stored dispatch record carries a `schemaVersion` this build no longer reads. */
export interface TurnRecordStaleVersionError {
  readonly code: "TURN_RECORD_STALE_VERSION";
  readonly message: string;
  readonly register: TurnRecordRegister;
  readonly key: string;
  readonly version: number;
}

/** Another writer moved or removed the record between this process's read and its write. */
export interface TurnRecordRevisionConflictError {
  readonly code: "TURN_RECORD_REVISION_CONFLICT";
  readonly message: string;
  readonly register: TurnRecordRegister;
  readonly key: string;
}

/** A create-once write found its key (or a ledger line's unique key) already taken. */
export interface TurnRecordAlreadyExistsError {
  readonly code: "TURN_RECORD_ALREADY_EXISTS";
  readonly message: string;
  readonly register: TurnRecordRegister;
  readonly key: string;
}

/** The retired `live/slack/` files would not read for their one-time import. */
export interface TurnImportUnreadableError {
  readonly code: "TURN_IMPORT_UNREADABLE";
  readonly message: string;
  readonly register: TurnRecordRegister;
  readonly source: string;
}

/** The runtime directory a turn materialises a working file into (a packet, a draft, a verdict drop) is unavailable. */
export interface TurnDropUnavailableError {
  readonly code: "TURN_DROP_UNAVAILABLE";
  readonly message: string;
}

/** Every failure a turn record's port reports. */
export type TurnRecordError =
  | TurnDropUnavailableError
  | TurnStoreUnavailableError
  | TurnRecordInvalidError
  | TurnRecordStaleVersionError
  | TurnRecordRevisionConflictError
  | TurnRecordAlreadyExistsError
  | TurnImportUnreadableError;

/** A read that joins a turn record to the ask lifecycle can fail either way; each keeps its own domain's code. */
export type TurnStoreError = TurnRecordError | AskLedgerError;

/** The factories for every {@link TurnRecordError}; each names the register it speaks for. */
export const TurnRecordErrors = {
  alreadyExists: ({ key, register }: { key: string; register: TurnRecordRegister }): TurnRecordAlreadyExistsError => ({
    code: "TURN_RECORD_ALREADY_EXISTS",
    key,
    message: `the ${register} store already holds ${key}`,
    register,
  }),
  dropUnavailable: ({ reason }: { reason: string }): TurnDropUnavailableError => ({
    code: "TURN_DROP_UNAVAILABLE",
    message: `a turn's working files could not be placed in the runtime directory: ${reason}`,
  }),
  importUnreadable: ({
    detail,
    register,
    source,
  }: {
    detail: string;
    register: TurnRecordRegister;
    source: string;
  }): TurnImportUnreadableError => ({
    code: "TURN_IMPORT_UNREADABLE",
    message: `the ${register} store could not import its retired file ${source}: ${detail}`,
    register,
    source,
  }),
  invalid: ({
    detail,
    key,
    register,
  }: {
    detail: string;
    key: string;
    register: TurnRecordRegister;
  }): TurnRecordInvalidError => ({
    code: "TURN_RECORD_INVALID",
    detail,
    key,
    message: `the ${register} record ${key} is invalid: ${detail}`,
    register,
  }),
  revisionConflict: ({
    key,
    register,
  }: {
    key: string;
    register: TurnRecordRegister;
  }): TurnRecordRevisionConflictError => ({
    code: "TURN_RECORD_REVISION_CONFLICT",
    key,
    message: `the ${register} record ${key} was changed by another process first — re-read it and judge again`,
    register,
  }),
  staleVersion: ({
    key,
    register,
    version,
  }: {
    key: string;
    register: TurnRecordRegister;
    version: number;
  }): TurnRecordStaleVersionError => ({
    code: "TURN_RECORD_STALE_VERSION",
    key,
    message: `the ${register} record ${key} is schema v${String(version)}, which this build no longer understands`,
    register,
    version,
  }),
  storeUnavailable: ({
    doing,
    reason,
    register,
  }: {
    doing: string;
    reason: string;
    register: TurnRecordRegister;
  }): TurnStoreUnavailableError => ({
    code: "TURN_STORE_UNAVAILABLE",
    message: `the ${register} store could not ${doing}: ${reason}`,
    register,
  }),
} as const;
