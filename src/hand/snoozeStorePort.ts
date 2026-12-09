/**
 * The owner's snoozes over the store — the `hand-snoozes` row of `singleton_register`
 * (`../store/singletonRegister.ts`), one keyed document (`../store/keyedRegisterDocument.ts`) holding every snoozed
 * step under its id.
 *
 * The retired `hand-steps/snoozes/<id>.json` directory (`./snoozeStore.ts`) kept one property this row keeps: an entry
 * that will not read still HOLDS its step down, and is named, rather than reading as "not snoozed". So the import
 * carries every record that read under its id AND every file that would not, as an `unreadable` entry with why.
 *
 * ## Read: the row, else the retired directory once, else an empty row
 *
 * An absent directory imports the empty document, deliberately creating revision 1, so a record an old build writes
 * LATER never becomes the authority. A directory that will not even list refuses the import rather than importing
 * nothing. From then on the directory is read by nothing.
 *
 * ## A change: one read, one compare-and-set, never retried
 *
 * A conflict is `HAND_STATE_REVISION_CONFLICT`; an outage `HAND_STATE_STORE_UNAVAILABLE`, never "awake". Recording a
 * snooze does NOT depart the push ledger here: that is the caller's two-register order (departure first, then the
 * snooze), kept in `./snoozeStore.ts`'s `recordSnooze` and carried over when its callers move to these ports.
 */
import { err, ok, type Result } from "#lib/result.js";

import { changeImportedSingleton, readImportedSingleton } from "../store/importedSingleton.js";
import {
  decodeKeyedRegisterDocument,
  foldKeyedRegister,
  type KeyedRegisterDocument,
  keyedEntryStands,
  keyedRegisterImportOf,
  withKeyedRecord,
  withoutKeyedEntry,
} from "../store/keyedRegisterDocument.js";
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterErrorFactories,
  type SingletonRegisterOperations,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../store/singletonRegister.js";
import { type HandStepError, HandStepErrors } from "./errors.js";
import { readSnoozes, type SnoozeRead, type SnoozeRecord, snoozeRecordOf } from "./snoozeStore.js";

const REGISTER = "hand-snoozes";

/** The one door every reader and writer of the owner's snoozes goes through. */
export interface SnoozeStorePort {
  /** Every snooze that reads, and every entry that does not, by step id. */
  readonly read: (request: { readonly home: string }) => Promise<Result<SnoozeRead, HandStepError>>;
  /** One step's snooze: undefined when none stands, the refusal when its entry will not read. */
  readonly find: (request: {
    readonly home: string;
    readonly id: string;
  }) => Promise<Result<SnoozeRecord | undefined, HandStepError>>;
  /** Whether a snooze stands on one step, read or not. */
  readonly stands: (request: { readonly home: string; readonly id: string }) => Promise<Result<boolean, HandStepError>>;
  /** Keep one snooze, replacing any earlier one on the same step. */
  readonly record: (request: {
    readonly home: string;
    readonly record: SnoozeRecord;
  }) => Promise<Result<void, HandStepError>>;
  /** Drop one step's snooze, whatever it held; false, writing nothing, when none stood. */
  readonly forget: (request: { readonly home: string; readonly id: string }) => Promise<Result<boolean, HandStepError>>;
}

/** The domain's two register failures, naming this register. */
const ERRORS: SingletonRegisterErrorFactories<HandStepError> = {
  revisionConflict: ({ expectedRevision }) =>
    HandStepErrors.handStateRevisionConflict({ expectedRevision, register: REGISTER }),
  storeUnavailable: ({ doing, reason }) =>
    HandStepErrors.handStateStoreUnavailable({ doing, reason, register: REGISTER }),
};

/**
 * Where one entry sits, named in a refusal the way a retired file's path was.
 *
 * @param key the step id
 * @returns the register and key
 */
function entrySource({ key }: { key: string }): string {
  return `the ${REGISTER} register's entry ${key}`;
}

/**
 * Every entry of a document read through the snooze record check.
 *
 * @param document the register as read
 * @returns the records, the unreadable ids and each one's problem
 */
function snoozeReadOf({ document }: { document: KeyedRegisterDocument }): SnoozeRead {
  return foldKeyedRegister<SnoozeRecord, HandStepError>({
    document,
    parse: ({ key, value }) => snoozeRecordOf({ key, path: entrySource({ key }), value }),
    unreadableProblem: ({ key, why }) => HandStepErrors.snoozeStore({ cause: why, path: entrySource({ key }) }),
  });
}

/**
 * The register seams every port shares bar the connection: the retired directory's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function snoozeStoreDomainSeams(): Omit<
  SingletonRegisterSeams<KeyedRegisterDocument, HandStepError>,
  "connect"
> {
  return {
    decodeStored: ({ value }) =>
      decodeKeyedRegisterDocument({
        invalid: ({ why }) => HandStepErrors.handStateInvalid({ register: REGISTER, why }),
        value,
      }),
    errors: ERRORS,
    readImport: ({ home }) =>
      keyedRegisterImportOf({
        keyOf: (record) => record.id,
        read: readSnoozes({ home }),
        whyOf: (problem) =>
          problem.code === "SNOOZE_STORE" ? `${problem.cause} (at ${problem.path})` : problem.message,
      }),
  };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function snoozeStorePortOver({
  register,
}: {
  register: SingletonRegisterOperations<KeyedRegisterDocument, HandStepError>;
}): SnoozeStorePort {
  const read = async ({ home }: { home: string }): Promise<Result<KeyedRegisterDocument, HandStepError>> =>
    (await readImportedSingleton({ errors: ERRORS, home, register })).map(({ document }) => document);
  return {
    find: async ({ home, id }) => {
      const document = await read({ home });
      if (document.isErr()) {
        return err(document.error);
      }
      if (!keyedEntryStands({ document: document.value, key: id })) {
        return ok(undefined);
      }
      const entry = document.value.entries[id]!;
      if (!("value" in entry)) {
        return err(HandStepErrors.snoozeStore({ cause: entry.unreadable, path: entrySource({ key: id }) }));
      }
      return snoozeRecordOf({ key: id, path: entrySource({ key: id }), value: entry.value });
    },
    forget: ({ home, id }) =>
      changeImportedSingleton({
        change: ({ document }) => {
          if (!keyedEntryStands({ document, key: id })) {
            return { answer: false, next: undefined };
          }
          return { answer: true, next: withoutKeyedEntry({ document, key: id }) };
        },
        errors: ERRORS,
        home,
        register,
      }),
    read: async ({ home }) => (await read({ home })).map((document) => snoozeReadOf({ document })),
    record: ({ home, record }) =>
      changeImportedSingleton({
        change: ({ document }) => ({
          answer: undefined,
          next: withKeyedRecord({ document, key: record.id, value: record }),
        }),
        errors: ERRORS,
        home,
        register,
      }),
    stands: async ({ home, id }) => (await read({ home })).map((document) => keyedEntryStands({ document, key: id })),
  };
}

/**
 * The production port: the store the home selects. Constructed once by a composition root, never by library code.
 *
 * @returns the port every snooze reader and writer is handed
 */
export function snoozeStorePort(): SnoozeStorePort {
  return snoozeStorePortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...snoozeStoreDomainSeams(), id: REGISTER }),
    }),
  });
}
