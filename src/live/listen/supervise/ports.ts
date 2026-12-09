/**
 * The listener's durable records over the store: the arm journal (ledger `listener-arms`), the last connection reading
 * (singleton `listener-connections`) and the captured tags (ledger `listener-captures`), each behind its own port.
 *
 * The arm record, the heartbeat and the per-arm logs are NOT here: they only mean something while a listener runs, so
 * they stay in the home's runtime directory (`./store.ts`).
 *
 * ## The row is the authority
 *
 * Each register imports its retired file ONCE (`./listenerHomeImport.ts`) and never reads it again. A store outage is
 * the typed `LISTENER_STATE_STORE_UNAVAILABLE` (`LISTENER_CAPTURE_STORE_UNAVAILABLE` for a captured tag), never the
 * file — and a supervisor that cannot read the journal must say so rather than judge it empty, since a journal read
 * as empty arms a SECOND listener beside a live one.
 *
 * ## Writes are never retried
 *
 * The connection reading is one read then one compare-and-set; a conflict (a second listener wrote first) is
 * `LISTENER_STATE_REVISION_CONFLICT` and the caller narrates it. An append is one insert.
 *
 * ## The capture ledger has no reader, by design
 *
 * `listener-captures` is recorded and never consumed: no verb reads it and nothing here wakes on it (AGENTS.md rule 2).
 */
import { err, ok, type Result } from "#lib/result.js";

import { type SupervisorEventPort, supervisorEventPort } from "../../../events/store.js";
import {
  forEachLedgerPage,
  type LedgerErrorFactories,
  type LedgerOperations,
  ledgerLineText,
  ledgerRegister,
  productionLedgerSeams,
  type StoredLedgerLine,
} from "../../../store/ledgerRegister.js";
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterErrorFactories,
  type SingletonRegisterOperations,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../../../store/singletonRegister.js";
import { type ListenerStateError, ListenerStateErrors } from "./errors.js";
import {
  listenerArmsImportFiles,
  listenerCapturesImportFiles,
  readRetiredConnectionObservation,
} from "./listenerHomeImport.js";
import { type ListenerArmEvent, parseListenerArmEvent } from "./rearm.js";
import { parseSocketConnectionObservation, type SocketConnectionObservation } from "./socketBudget.js";

/** The listener's operation over its arm journal. */
export interface ListenerArmPort {
  /** Append one event to the journal. */
  readonly append: (request: {
    readonly home: string;
    readonly event: ListenerArmEvent;
  }) => Promise<Result<void, ListenerStateError>>;
  /** Every journalled event in order, with how many lines would not decode (counted, never silently dropped). */
  readonly readAll: (request: { readonly home: string }) => Promise<
    Result<
      {
        readonly events: readonly ListenerArmEvent[];
        readonly unreadable: number;
      },
      ListenerStateError
    >
  >;
  /** The newest `limit` raw lines, oldest first, so a caller can see a torn or undecodable line `readAll` skips. */
  readonly readRaw: (request: {
    readonly home: string;
    readonly limit: number;
  }) => Promise<Result<readonly StoredLedgerLine[], ListenerStateError>>;
}

/** The listener's operation over its last Socket Mode connection reading. */
export interface ListenerConnectionPort {
  /** The reading, `undefined` when none has ever been taken. */
  readonly read: (request: {
    readonly home: string;
  }) => Promise<Result<SocketConnectionObservation | undefined, ListenerStateError>>;
  /** Replace the reading: one read, one compare-and-set, never retried. */
  readonly replace: (request: {
    readonly home: string;
    readonly observation: SocketConnectionObservation;
  }) => Promise<Result<void, ListenerStateError>>;
}

/** The listener's operation over the tags it captured. */
export interface ListenerCapturePort {
  /** Record one captured tag as one line. */
  readonly append: (request: {
    readonly home: string;
    readonly line: string;
  }) => Promise<Result<void, ListenerStateError>>;
}

/** Every port a listener verb is handed, built once at the verb: its own three, and the supervisor stream it tells. */
export interface ListenerPorts {
  readonly arms: ListenerArmPort;
  readonly connections: ListenerConnectionPort;
  readonly captures: ListenerCapturePort;
  readonly events: SupervisorEventPort;
}

/** Lines per page when the journal is read whole. */
const JOURNAL_PAGE_LINES = 500;

/**
 * The arm journal's failure factories: every store failure is a listener supervision state error.
 *
 * @returns the factories the ledger adapter builds its failures with
 */
export function listenerArmLedgerErrors(): LedgerErrorFactories<ListenerStateError> {
  return {
    alreadyAppended: ({ uniqueKey, seq }) =>
      ListenerStateErrors.storeUnavailable({
        doing: "append the arm event",
        reason: `unique key ${uniqueKey} is already taken at seq ${String(seq)}`,
      }),
    importUnreadable: ListenerStateErrors.importUnreadable,
    lineInvalid: ({ detail }) => ListenerStateErrors.invalid({ field: "arm journal line", found: detail }),
    storeUnavailable: ListenerStateErrors.storeUnavailable,
  };
}

/**
 * The capture ledger's failure factories: an outage is the capture-specific code the handler narrates.
 *
 * @returns the factories the ledger adapter builds its failures with
 */
export function listenerCaptureLedgerErrors(): LedgerErrorFactories<ListenerStateError> {
  return {
    alreadyAppended: ({ uniqueKey, seq }) =>
      ListenerStateErrors.captureStoreUnavailable({
        reason: `unique key ${uniqueKey} is already taken at seq ${String(seq)}`,
      }),
    importUnreadable: ListenerStateErrors.importUnreadable,
    lineInvalid: ({ detail }) => ListenerStateErrors.invalid({ field: "captured tag line", found: detail }),
    storeUnavailable: ({ doing, reason }) =>
      ListenerStateErrors.captureStoreUnavailable({ reason: `the store could not ${doing}: ${reason}` }),
  };
}

/**
 * The connection register's failure factories.
 *
 * @returns the factories the singleton adapter builds its failures with
 */
export function listenerConnectionErrors(): SingletonRegisterErrorFactories<ListenerStateError> {
  return {
    revisionConflict: ListenerStateErrors.revisionConflict,
    storeUnavailable: ListenerStateErrors.storeUnavailable,
  };
}

/**
 * The connection register's seams bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function listenerConnectionDomainSeams(): Omit<
  SingletonRegisterSeams<SocketConnectionObservation, ListenerStateError>,
  "connect"
> {
  return {
    decodeStored: ({ value }) => parseSocketConnectionObservation({ raw: value }),
    errors: listenerConnectionErrors(),
    readImport: ({ home }) => readRetiredConnectionObservation({ home }),
  };
}

/**
 * The arm journal port over whichever ledger operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param ledger the ledger's append and reads
 * @returns the port
 */
export function listenerArmPortOver({ ledger }: { ledger: LedgerOperations<ListenerStateError> }): ListenerArmPort {
  return {
    append: async ({ home, event }) =>
      (await ledger.append({ home, line: JSON.stringify(event), stream: "", uniqueKey: undefined })).map(
        () => undefined,
      ),
    readAll: async ({ home }) => {
      const events: ListenerArmEvent[] = [];
      let unreadable = 0;
      const visited = await forEachLedgerPage({
        home,
        ledger,
        pageSize: JOURNAL_PAGE_LINES,
        stream: undefined,
        visit: (page) => {
          for (const stored of page) {
            const line = ledgerLineText({ line: stored.line });
            const event = line === undefined ? undefined : parseListenerArmEvent({ line });
            if (event === undefined) {
              unreadable += 1;
            } else {
              events.push(event);
            }
          }
        },
      });
      if (visited.isErr()) {
        return err(visited.error);
      }
      return ok({ events, unreadable });
    },
    readRaw: ({ home, limit }) => ledger.readTail({ home, limit, stream: undefined }),
  };
}

/**
 * The connection port over whichever register operations it is handed.
 *
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function listenerConnectionPortOver({
  register,
}: {
  register: SingletonRegisterOperations<SocketConnectionObservation, ListenerStateError>;
}): ListenerConnectionPort {
  return {
    read: async ({ home }) => (await register.read({ home })).map((snapshot) => snapshot.document),
    replace: async ({ home, observation }) => {
      const read = await register.read({ home });
      if (read.isErr()) {
        return err(read.error);
      }
      const set = await register.compareAndSet({
        document: observation,
        expectedRevision: read.value.revision,
        home,
      });
      return set.map(() => undefined);
    },
  };
}

/**
 * The capture port over whichever ledger operations it is handed.
 *
 * @param ledger the ledger's append
 * @returns the port
 */
export function listenerCapturePortOver({
  ledger,
}: {
  ledger: LedgerOperations<ListenerStateError>;
}): ListenerCapturePort {
  return {
    append: async ({ home, line }) =>
      (await ledger.append({ home, line, stream: "", uniqueKey: undefined })).map(() => undefined),
  };
}

/**
 * The production ports: the store the home selects. Built once at the verb or the listener process and handed down.
 *
 * @returns the arm journal, connection and capture ports
 */
export function listenerPorts(): ListenerPorts {
  return {
    arms: listenerArmPortOver({
      ledger: ledgerRegister({
        seams: productionLedgerSeams({
          errors: listenerArmLedgerErrors(),
          importFiles: listenerArmsImportFiles,
          ledger: "listener-arms",
        }),
      }),
    }),
    captures: listenerCapturePortOver({
      ledger: ledgerRegister({
        seams: productionLedgerSeams({
          errors: listenerCaptureLedgerErrors(),
          importFiles: listenerCapturesImportFiles,
          ledger: "listener-captures",
        }),
      }),
    }),
    connections: listenerConnectionPortOver({
      register: singletonRegister({
        seams: productionSingletonRegisterSeams({
          ...listenerConnectionDomainSeams(),
          id: "listener-connections",
        }),
      }),
    }),
    events: supervisorEventPort(),
  };
}
