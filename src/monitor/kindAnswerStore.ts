/**
 * The owner's two kind answers over the store — the `hand-note-mutes` and `hand-escalation-holds` rows of
 * `singleton_register` (`../store/singletonRegister.ts`) — as ONE generic port instantiated twice, each a keyed
 * document (`../store/keyedRegisterDocument.ts`) holding a record under its kind or subject.
 *
 * The retired `hand-steps/mutes/` and `hand-steps/escalations/` directories (`./kindAnswerFiles.ts`) failed CLOSED: a
 * record file that stands keeps its note down whether or not it reads. The rows keep that: the import carries every
 * record that read AND every file that would not, as an `unreadable` entry with why, and `stands` asks only whether
 * the key is present.
 *
 * ## Read: the row, else the retired directory once, else an empty row
 *
 * An absent directory imports the empty document, deliberately creating revision 1, so a record an old build writes
 * LATER never becomes the authority. A directory that will not list (or cannot be searched) refuses the import. From
 * then on it is read by nothing.
 *
 * ## A change: one read, one compare-and-set, never retried
 *
 * A conflict is `MONITOR_REGISTER_CONFLICT`; an outage `MONITOR_REGISTER_UNAVAILABLE`, never "unmuted" or "not held":
 * the automatic raiser does not launch on either.
 */
import { isRecord } from "#lib/parsers.js";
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
import { type KindAnswerFileError, type KindAnswerStoreError, MonitorErrors } from "./errors.js";
import { type EscalationHold, parseEscalationHold, readEscalationHolds } from "./escalationHolds.js";
import type { KindAnswerRead } from "./kindAnswerFiles.js";
import { type NoteMute, parseNoteMute, readNoteMutes } from "./noteMutes.js";

/** The one door every reader and writer of one kind answer goes through. */
export interface KindAnswerStorePort<T> {
  /** Every record that reads, and every entry that does not, by key. */
  readonly read: (request: { readonly home: string }) => Promise<Result<KindAnswerRead<T>, KindAnswerStoreError>>;
  /** Whether a key stands, read or not — the fail-closed question every suppression asks. */
  readonly stands: (request: {
    readonly home: string;
    readonly key: string;
  }) => Promise<Result<boolean, KindAnswerStoreError>>;
  /** Keep one record under its key, replacing any earlier one. */
  readonly record: (request: {
    readonly home: string;
    readonly key: string;
    readonly value: T;
  }) => Promise<Result<void, KindAnswerStoreError>>;
  /** Remove one key's entry, whatever it held; false, writing nothing, when none stood. */
  readonly forget: (request: {
    readonly home: string;
    readonly key: string;
  }) => Promise<Result<boolean, KindAnswerStoreError>>;
}

/** One kind answer: which row, its record check, the key a record sits under and the retired directory's read. */
export interface KindAnswerDomain<T> {
  readonly register: "hand-note-mutes" | "hand-escalation-holds";
  /** The record check the retired files used, refusing a record whose key it does not name. */
  readonly parse: (request: {
    readonly object: Record<string, unknown>;
    readonly key: string;
    readonly path: string;
  }) => Result<T, KindAnswerFileError>;
  readonly keyOf: (record: T) => string;
  /** The retired directory, read by its own file reader. */
  readonly readRetired: (request: { readonly home: string }) => KindAnswerRead<T>;
}

/** The owner's note mutes, keyed by monitor kind. */
export const NOTE_MUTE_ANSWERS: KindAnswerDomain<NoteMute> = {
  keyOf: (mute) => mute.monitorId,
  parse: parseNoteMute,
  readRetired: readNoteMutes,
  register: "hand-note-mutes",
};

/** The owner's escalation holds, keyed by the card's occurrence base. */
export const ESCALATION_HOLD_ANSWERS: KindAnswerDomain<EscalationHold> = {
  keyOf: (hold) => hold.base,
  parse: parseEscalationHold,
  readRetired: readEscalationHolds,
  register: "hand-escalation-holds",
};

/**
 * The domain's two register failures, naming its register.
 *
 * @param domain which kind answer
 * @returns the factories
 */
function errorsOf<T>({
  domain,
}: {
  domain: KindAnswerDomain<T>;
}): SingletonRegisterErrorFactories<KindAnswerStoreError> {
  return {
    revisionConflict: ({ expectedRevision }) =>
      MonitorErrors.monitorRegisterConflict({ expectedRevision, register: domain.register }),
    storeUnavailable: ({ doing, reason }) =>
      MonitorErrors.monitorRegisterUnavailable({ doing, reason, register: domain.register }),
  };
}

/**
 * Where one entry sits, named in a refusal the way a retired file's path was.
 *
 * @param register the row
 * @param key the entry's key
 * @returns the register and key
 */
function entrySource({ register, key }: { register: string; key: string }): string {
  return `the ${register} register's entry ${key}`;
}

/**
 * Every entry of a document read through the domain's record check.
 *
 * @param domain which kind answer
 * @param document the register as read
 * @returns the records, the unreadable keys and each one's problem
 */
function kindAnswerReadOf<T>({
  domain,
  document,
}: {
  domain: KindAnswerDomain<T>;
  document: KeyedRegisterDocument;
}): KindAnswerRead<T> {
  return foldKeyedRegister<T, KindAnswerFileError>({
    document,
    parse: ({ key, value }) => {
      const path = entrySource({ key, register: domain.register });
      if (!isRecord(value)) {
        return err(MonitorErrors.kindAnswerStore({ cause: "the record is not an object", path }));
      }
      return domain.parse({ key, object: value, path });
    },
    unreadableProblem: ({ key, why }) =>
      MonitorErrors.kindAnswerStore({ cause: why, path: entrySource({ key, register: domain.register }) }),
  });
}

/**
 * The register seams every port of one kind answer shares bar the connection.
 *
 * @param domain which kind answer
 * @returns the import read, decoder and error factories
 */
export function kindAnswerDomainSeams<T>({
  domain,
}: {
  domain: KindAnswerDomain<T>;
}): Omit<SingletonRegisterSeams<KeyedRegisterDocument, KindAnswerStoreError>, "connect"> {
  return {
    decodeStored: ({ value }) =>
      decodeKeyedRegisterDocument({
        invalid: ({ why }) => MonitorErrors.monitorRegisterInvalid({ register: domain.register, why }),
        value,
      }),
    errors: errorsOf({ domain }),
    readImport: ({ home }) =>
      keyedRegisterImportOf({
        keyOf: domain.keyOf,
        read: domain.readRetired({ home }),
        whyOf: (problem) => `${problem.cause} (at ${problem.path})`,
      }),
  };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param domain which kind answer
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function kindAnswerStorePortOver<T>({
  domain,
  register,
}: {
  domain: KindAnswerDomain<T>;
  register: SingletonRegisterOperations<KeyedRegisterDocument, KindAnswerStoreError>;
}): KindAnswerStorePort<T> {
  const errors = errorsOf({ domain });
  const read = async ({ home }: { home: string }): Promise<Result<KeyedRegisterDocument, KindAnswerStoreError>> =>
    (await readImportedSingleton({ errors, home, register })).map(({ document }) => document);
  return {
    forget: ({ home, key }) =>
      changeImportedSingleton({
        change: ({ document }) => {
          if (!keyedEntryStands({ document, key })) {
            return { answer: false, next: undefined };
          }
          return { answer: true, next: withoutKeyedEntry({ document, key }) };
        },
        errors,
        home,
        register,
      }),
    read: async ({ home }) => (await read({ home })).map((document) => kindAnswerReadOf({ document, domain })),
    record: ({ home, key, value }) =>
      changeImportedSingleton({
        change: ({ document }) => ({ answer: undefined, next: withKeyedRecord({ document, key, value }) }),
        errors,
        home,
        register,
      }),
    stands: async ({ home, key }) => {
      const document = await read({ home });
      if (document.isErr()) {
        return err(document.error);
      }
      return ok(keyedEntryStands({ document: document.value, key }));
    },
  };
}

/**
 * One kind answer's production port: the store the home selects. Constructed once by a composition root.
 *
 * @param domain which kind answer
 * @returns the port
 */
function productionKindAnswerStorePort<T>({ domain }: { domain: KindAnswerDomain<T> }): KindAnswerStorePort<T> {
  return kindAnswerStorePortOver({
    domain,
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...kindAnswerDomainSeams({ domain }), id: domain.register }),
    }),
  });
}

/**
 * The production note-mute port.
 *
 * @returns the port `hand mute`, the note's More… press and every automatic raise are handed
 */
export function noteMuteStorePort(): KindAnswerStorePort<NoteMute> {
  return productionKindAnswerStorePort({ domain: NOTE_MUTE_ANSWERS });
}

/**
 * The production escalation-hold port.
 *
 * @returns the port the note's "when it gets worse" press and the escalation stage are handed
 */
export function escalationHoldStorePort(): KindAnswerStorePort<EscalationHold> {
  return productionKindAnswerStorePort({ domain: ESCALATION_HOLD_ANSWERS });
}
