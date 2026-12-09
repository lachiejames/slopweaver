/**
 * The monitor lane's typed failures — one union, scoped to this directory, per `.claude/rules/error-handling.md`.
 *
 * There is deliberately NO ledger-read failure here: this lane keeps no record of what the owner has been told, because the
 * hand register already does and a second copy would be the surface the two eventually disagree on. What it does
 * keep is the owner's two kind answers (`./noteMutes.ts`, `./escalationHolds.ts`) — what they SAID about a kind's note, which
 * no register row carries — so those stores' failures and a kind answer this lane will not honour are here, beside the
 * failures of the three `singleton_register` rows this lane owns (`./kindAnswerStore.ts`, `./fleetHealthShownStore.ts`).
 *
 * Pure: shapes and factories, no I/O.
 */

/** A monitor's source was read but carried a shape this lane does not understand. */
export interface SourceShapeError {
  readonly code: "SOURCE_SHAPE";
  readonly message: string;
  readonly monitorId: string;
}

/** A value destined for the emitted filter script cannot be safely quoted into it. */
export interface ScriptUnsafeError {
  readonly code: "SCRIPT_UNSAFE";
  readonly message: string;
  readonly value: string;
}

/** A card's line is longer than the hand register allows. Rule 7: refuse, never truncate. */
export interface CardTooLongError {
  readonly code: "CARD_TOO_LONG";
  readonly message: string;
  readonly field: string;
}

/** The emitted filter script could not be written where the caller asked for it. */
export interface FilterUnwritableError {
  readonly code: "FILTER_UNWRITABLE";
  readonly message: string;
  readonly path: string;
}

/**
 * One kind-answer record would not read — an entry of the mutes or holds register, or a file in a retired directory
 * that register's import read — or a press could not be read or consumed. Every reader fails CLOSED on it — an
 * unreadable record keeps the note down — because a note the owner asked never to see again coming back is the louder
 * wrong, and the card is still on the Queue either way.
 */
export interface KindAnswerFileError {
  readonly code: "KIND_ANSWER_STORE";
  readonly message: string;
  /** The record file, or for a store row the register and key it sits under. */
  readonly path: string;
  readonly cause: string;
}

/** The monitor lane's three registers that are one `singleton_register` row each. */
export type MonitorRegisterId = "hand-note-mutes" | "hand-escalation-holds" | "hand-fleet-health-shown";

/**
 * The store holding one of the monitor lane's registers could not be opened, read or written. Never an empty
 * register: no mute, hold or remembered note is inferred from an outage.
 */
export interface MonitorRegisterUnavailableError {
  readonly code: "MONITOR_REGISTER_UNAVAILABLE";
  readonly message: string;
  readonly register: MonitorRegisterId;
  /** Finishes "the store could not …". */
  readonly doing: string;
  readonly reason: string;
}

/** Another writer moved the register between this writer's read and its compare-and-set. Never retried here. */
export interface MonitorRegisterConflictError {
  readonly code: "MONITOR_REGISTER_CONFLICT";
  readonly message: string;
  readonly register: MonitorRegisterId;
  /** The revision the writer read; 0 when it expected no row at all. */
  readonly expectedRevision: number;
}

/** The register's stored document, or the retired file its import read, is not one this build can read whole. */
export interface MonitorRegisterInvalidError {
  readonly code: "MONITOR_REGISTER_INVALID";
  readonly message: string;
  readonly register: MonitorRegisterId;
  readonly why: string;
}

/** Every way a kind-answer store (mutes, escalation holds) fails, its record files' and its store row's alike. */
export type KindAnswerStoreError =
  KindAnswerFileError | MonitorRegisterUnavailableError | MonitorRegisterConflictError | MonitorRegisterInvalidError;

/**
 * A kind answer this lane will not honour: the step is no monitor's card, the kind is a notice whose note is its only
 * delivery, the monitor declares no `worsens`, the press carries no instant, or the kind is not one declared.
 */
export interface KindAnswerRefusedError {
  readonly code: "KIND_ANSWER_REFUSED";
  readonly message: string;
  /** The step or the kind the answer named. */
  readonly subject: string;
  readonly why: string;
}

/** Every way the monitor lane fails; the fleet-health memory's register failures arrive through the kind answers'. */
export type MonitorError =
  | CardTooLongError
  | FilterUnwritableError
  | KindAnswerRefusedError
  | KindAnswerStoreError
  | ScriptUnsafeError
  | SourceShapeError;

/**
 * The factories every monitor failure is built through — tests construct fixtures with these too, so a
 * factory that stops matching its own type fails a test rather than a reader.
 */
export const MonitorErrors = {
  cardTooLong: ({ field, length, cap }: { field: string; length: number; cap: number }): CardTooLongError => ({
    code: "CARD_TOO_LONG",
    field,
    message:
      `a monitor card's ${field} is ${String(length)} characters against a cap of ${String(cap)} — the ` +
      `register refuses rather than truncating, because a line that stops mid-sentence is the failure rule 7 names`,
  }),
  filterUnwritable: ({ path, detail }: { path: string; detail: string }): FilterUnwritableError => ({
    code: "FILTER_UNWRITABLE",
    message: `the cmux notification filter could not be written to ${path}: ${detail}`,
    path,
  }),
  kindAnswerRefused: ({ subject, why }: { subject: string; why: string }): KindAnswerRefusedError => ({
    code: "KIND_ANSWER_REFUSED",
    message: `the kind answer on ${subject} was not honoured: ${why}`,
    subject,
    why,
  }),
  kindAnswerStore: ({ path, cause }: { path: string; cause: string }): KindAnswerFileError => ({
    cause,
    code: "KIND_ANSWER_STORE",
    message: `the kind answer store at ${path} failed: ${cause} — the note stays down rather than read as unmuted`,
    path,
  }),
  monitorRegisterUnavailable: ({
    register,
    doing,
    reason,
  }: {
    register: MonitorRegisterId;
    doing: string;
    reason: string;
  }): MonitorRegisterUnavailableError => ({
    code: "MONITOR_REGISTER_UNAVAILABLE",
    doing,
    message: `the store could not ${doing} for the ${register} register: ${reason} — refusing rather than reading it empty`,
    reason,
    register,
  }),
  monitorRegisterConflict: ({
    register,
    expectedRevision,
  }: {
    register: MonitorRegisterId;
    expectedRevision: number;
  }): MonitorRegisterConflictError => ({
    code: "MONITOR_REGISTER_CONFLICT",
    expectedRevision,
    message:
      `the ${register} register moved after it was read at revision ${String(expectedRevision)}, so this write ` +
      "was refused rather than overwriting the one that landed first — read it again and decide again",
    register,
  }),
  monitorRegisterInvalid: ({
    register,
    why,
  }: {
    register: MonitorRegisterId;
    why: string;
  }): MonitorRegisterInvalidError => ({
    code: "MONITOR_REGISTER_INVALID",
    message: `the ${register} register will not read: ${why} — refusing rather than reading it empty`,
    register,
    why,
  }),
  scriptUnsafe: ({ value }: { value: string }): ScriptUnsafeError => ({
    code: "SCRIPT_UNSAFE",
    message:
      `the value ${value} cannot be quoted into the notification filter script — refusing to emit a script ` +
      `whose behaviour depends on how a shell parses it`,
    value,
  }),
  sourceShape: ({ monitorId, detail }: { monitorId: string; detail: string }): SourceShapeError => ({
    code: "SOURCE_SHAPE",
    message: `monitor ${monitorId} read its source but did not understand it: ${detail}`,
    monitorId,
  }),
} as const;
