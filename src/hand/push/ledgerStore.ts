/**
 * The push lane's memory over the store — the `hand-push-state` row of `singleton_register`
 * (`../../store/singletonRegister.ts`): the last pass the lane recorded, so nothing is pushed twice.
 *
 * The retired `hand-steps/pushed.jsonl` (`./ledger.ts`) was an append-only log read only for its LAST row, so the row
 * holds exactly that: `{ last: PushLedgerRow | null }`. Recording a departure still matters as much as an arrival
 * (`./ledger.ts` says why); it is now a compare-and-set on that one row rather than an appended line.
 *
 * ## Read: the row, else the retired file once, else an empty row
 *
 * No row imports the file's last valid row ONCE — a malformed earlier line refuses the import exactly as the file's own
 * read refuses it, because reading it as empty would re-push everything the owner was already told about. No file
 * imports `{ last: null }`, deliberately creating revision 1, so a ledger an old build appends LATER never becomes the
 * authority. From then on the file is read by nothing.
 *
 * ## A change: one read, one compare-and-set, never retried
 *
 * A conflict is `HAND_STATE_REVISION_CONFLICT` and the pass that met it decides again. A store outage is
 * `HAND_STATE_STORE_UNAVAILABLE`, never an empty set: `hand push` exits before sending rather than re-notifying
 * everything.
 */
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

import { changeImportedSingleton, readImportedSingleton } from "../../store/importedSingleton.js";
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterErrorFactories,
  type SingletonRegisterOperations,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../../store/singletonRegister.js";
import { type HandStepError, HandStepErrors } from "../errors.js";
import { type PushLedgerRow, pushRowOf, readLastPushRow } from "./ledger.js";
import type { PushedBefore } from "./select.js";

const REGISTER = "hand-push-state";

/** The row's document: the last pass recorded, or none yet. */
export interface PushLedgerDocument {
  readonly last: PushLedgerRow | null;
}

/** The one door the push lane, and a snooze departing a step, go through. */
export interface PushLedgerPort {
  /** The set the last recorded pass saw; an empty row is the empty set. */
  readonly read: (request: { readonly home: string }) => Promise<Result<PushedBefore, HandStepError>>;
  /** Record one pass as the last. */
  readonly record: (request: {
    readonly home: string;
    readonly row: PushLedgerRow;
  }) => Promise<Result<void, HandStepError>>;
  /** Take one subject out of the last pass's set; false, writing nothing, when it was not there. */
  readonly depart: (request: {
    readonly home: string;
    readonly subjectId: string;
    readonly atIso: string;
  }) => Promise<Result<boolean, HandStepError>>;
}

/** The domain's two register failures, naming this register. */
const ERRORS: SingletonRegisterErrorFactories<HandStepError> = {
  revisionConflict: ({ expectedRevision }) =>
    HandStepErrors.handStateRevisionConflict({ expectedRevision, register: REGISTER }),
  storeUnavailable: ({ doing, reason }) =>
    HandStepErrors.handStateStoreUnavailable({ doing, reason, register: REGISTER }),
};

/**
 * Decode the stored document whole.
 *
 * @param value the stored `jsonb`
 * @returns the document, or `HAND_STATE_INVALID`
 */
function decodePushLedgerDocument({ value }: { value: unknown }): Result<PushLedgerDocument, HandStepError> {
  const invalid = ({ why }: { why: string }): HandStepError =>
    HandStepErrors.handStateInvalid({ register: REGISTER, why });
  if (!isRecord(value) || !Object.hasOwn(value, "last")) {
    return err(invalid({ why: "the document is not an object carrying `last`" }));
  }
  const last = value["last"];
  if (last === null) {
    return ok({ last: null });
  }
  return pushRowOf({ refuse: invalid, value: last }).map((row) => ({ last: row }));
}

/**
 * The register seams every port shares bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function pushLedgerDomainSeams(): Omit<SingletonRegisterSeams<PushLedgerDocument, HandStepError>, "connect"> {
  return {
    decodeStored: decodePushLedgerDocument,
    errors: ERRORS,
    readImport: ({ home }) =>
      readLastPushRow({ home }).map((row) => {
        if (row === undefined) {
          return { last: null };
        }
        return { last: row };
      }),
  };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function pushLedgerPortOver({
  register,
}: {
  register: SingletonRegisterOperations<PushLedgerDocument, HandStepError>;
}): PushLedgerPort {
  return {
    depart: ({ home, subjectId, atIso }) =>
      changeImportedSingleton({
        change: ({ document }) => {
          const before = document.last === null ? [] : document.last.outstanding;
          if (!before.includes(subjectId)) {
            return { answer: false, next: undefined };
          }
          const outstanding = before.filter((id) => id !== subjectId);
          return { answer: true, next: { last: { atIso, outstanding, sent: false } } };
        },
        errors: ERRORS,
        home,
        register,
      }),
    read: async ({ home }) => {
      const read = await readImportedSingleton({ errors: ERRORS, home, register });
      if (read.isErr()) {
        return err(read.error);
      }
      const { last } = read.value.document;
      return ok({ ids: last === null ? [] : last.outstanding });
    },
    record: ({ home, row }) =>
      changeImportedSingleton({
        change: () => ({ answer: undefined, next: { last: row } }),
        errors: ERRORS,
        home,
        register,
      }),
  };
}

/**
 * The production port: the store the home selects. Constructed once by a composition root, never by library code.
 *
 * @returns the port `hand push` and the snooze writer are handed
 */
export function pushLedgerPort(): PushLedgerPort {
  return pushLedgerPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...pushLedgerDomainSeams(), id: REGISTER }),
    }),
  });
}
