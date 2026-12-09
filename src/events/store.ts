/**
 * The supervisor stream in the store — the `supervisor-events` ledger (`ledger_line`, one row per event line, in `seq`
 * order) and its named cursors (keyed register `supervisor-event-cursors`).
 *
 * Every decision a caller makes about an event is made by a pure function in `./event.ts`; this module only appends
 * lines and hands back what it read, plus the `seq` to resume from.
 *
 * ## The position is a seq
 *
 * A reader resumes after the last `seq` it consumed. A seq is handed out by the insert that commits the line, so there
 * is no half-written record to stop short of. A requested position PAST the ledger's highest seq means the store
 * under the reader was reset: the read restarts from the beginning and says so (`gap`), rather than waiting forever
 * for a seq that will never come.
 *
 * ## Imported once, ledger first
 *
 * The retired `live/events/stream.jsonl` and its byte-offset cursors are imported by the ledger's first operation, in
 * ONE transaction that also turns each cursor's offset into a seq (`./supervisorEventHomeImport.ts`). So every cursor
 * operation here touches the ledger before the cursor register: the cursor register never imports anything itself.
 *
 * ## A store outage is a refusal, never the file
 *
 * Every failure is a {@link SupervisorEventStoreError}; nothing reads the retired files after the import.
 */
import { err, ok, type Result } from "#lib/result.js";

import { type KeyedRegisterOperations, keyedRegister, productionKeyedRegisterSeams } from "../store/keyedRegister.js";
import {
  type LedgerErrorFactories,
  type LedgerOperations,
  ledgerLineText,
  ledgerRegister,
  productionLedgerSeams,
  type StoredLedgerLine,
} from "../store/ledgerRegister.js";
import { decodeSupervisorEventCursor, type SupervisorEventCursorDocument, usableCursorName } from "./cursor.js";
import { type SupervisorEventStoreError, SupervisorEventStoreErrors } from "./errors.js";
import { parseSupervisorEvent, type SupervisorEvent, supervisorEventLine } from "./event.js";
import {
  readRetiredSupervisorCursors,
  refuseCursorImportOutsideStream,
  supervisorEventImportFiles,
} from "./supervisorEventHomeImport.js";

/** The stream is one ledger stream. */
const STREAM = "";

/** How many of the newest lines {@link SupervisorEventPort.readTail} callers ask for: the last handful of events. */
export const SUPERVISOR_TAIL_LINES = 200;

/** One decoded event, and the seq a reader that consumed it resumes after. */
export interface SupervisorStreamEntry {
  readonly seq: number;
  readonly event: SupervisorEvent;
}

/** What one read found. */
export interface SupervisorStreamRead {
  /** Every decodable event read, in seq order. */
  readonly entries: readonly SupervisorStreamEntry[];
  /** How many lines read would not decode. Dropped, per `./event.ts`, but counted. */
  readonly unreadable: number;
  /** True when the requested position was past the ledger's end, so the read restarted from the beginning. */
  readonly gap: boolean;
  /** The seq to resume after: the last line read, decodable or not; the start position when none was read. */
  readonly lastSeq: number;
}

/** A named cursor as stored: its position, and the revision a writer pins to. */
export interface SupervisorCursorPosition {
  readonly afterSeq: number;
  readonly revision: number;
}

/** The one door every publisher and reader of the supervisor stream goes through. */
export interface SupervisorEventPort {
  readonly append: (request: {
    readonly home: string;
    readonly event: SupervisorEvent;
  }) => Promise<Result<{ readonly seq: number }, SupervisorEventStoreError>>;
  readonly readAfter: (request: {
    readonly home: string;
    readonly afterSeq: number;
    readonly limit: number;
  }) => Promise<Result<SupervisorStreamRead, SupervisorEventStoreError>>;
  /** The newest `limit` lines, oldest first. */
  readonly readTail: (request: {
    readonly home: string;
    readonly limit: number;
  }) => Promise<Result<SupervisorStreamRead, SupervisorEventStoreError>>;
  readonly readCursor: (request: {
    readonly home: string;
    readonly name: string;
  }) => Promise<Result<SupervisorCursorPosition | undefined, SupervisorEventStoreError>>;
  /**
   * Record a position: an insert when `expectedRevision` is undefined, a compare-and-set otherwise; never retried.
   * Answers the revision now stored, which a `--follow` run pins its next write to.
   */
  readonly advanceCursor: (request: {
    readonly home: string;
    readonly name: string;
    readonly afterSeq: number;
    readonly expectedRevision: number | undefined;
  }) => Promise<Result<{ readonly revision: number }, SupervisorEventStoreError>>;
}

/** The ledger's failure factories, in this domain's union. */
export const SUPERVISOR_EVENT_LEDGER_ERRORS: LedgerErrorFactories<SupervisorEventStoreError> = {
  alreadyAppended: ({ uniqueKey }) => SupervisorEventStoreErrors.lineRefused({ detail: `key ${uniqueKey} is taken` }),
  importUnreadable: SupervisorEventStoreErrors.importUnreadable,
  lineInvalid: SupervisorEventStoreErrors.lineRefused,
  storeUnavailable: SupervisorEventStoreErrors.storeUnavailable,
};

/** The cursor register's failure factories, in this domain's union. */
export const SUPERVISOR_CURSOR_ERRORS = {
  alreadyExists: ({ key }: { key: string }): SupervisorEventStoreError =>
    SupervisorEventStoreErrors.cursorRevisionConflict({ name: key }),
  importUnreadable: SupervisorEventStoreErrors.importUnreadable,
  invalid: ({ key, detail }: { key: string; detail: string }): SupervisorEventStoreError =>
    SupervisorEventStoreErrors.cursorInvalid({ detail, name: key }),
  revisionConflict: ({ key }: { key: string }): SupervisorEventStoreError =>
    SupervisorEventStoreErrors.cursorRevisionConflict({ name: key }),
  storeUnavailable: SupervisorEventStoreErrors.storeUnavailable,
} as const;

/**
 * Decode read lines into events, counting the ones that will not.
 *
 * @param lines the stored lines, in seq order
 * @param gap whether the read restarted from the beginning
 * @param startSeq the position the read started after
 * @returns the read
 */
export function decodeSupervisorLines({
  lines,
  gap,
  startSeq,
}: {
  lines: readonly StoredLedgerLine[];
  gap: boolean;
  startSeq: number;
}): SupervisorStreamRead {
  const entries: SupervisorStreamEntry[] = [];
  let unreadable = 0;
  for (const stored of lines) {
    const text = ledgerLineText({ line: stored.line });
    const event = text === undefined ? undefined : parseSupervisorEvent({ line: text });
    if (event === undefined) {
      unreadable += 1;
    } else {
      entries.push({ event, seq: stored.seq });
    }
  }
  const last = lines.at(-1);
  return { entries, gap, lastSeq: last === undefined ? startSeq : last.seq, unreadable };
}

/**
 * The two cursor operations, each touching the ledger FIRST so its import (which carries the cursors) has run before
 * the cursor register is opened.
 *
 * @param ledger the `supervisor-events` ledger
 * @param cursors the `supervisor-event-cursors` register
 * @param now the clock a recorded cursor is stamped with
 * @returns `readCursor` and `advanceCursor`
 */
function cursorOperations({
  ledger,
  cursors,
  now,
}: {
  ledger: LedgerOperations<SupervisorEventStoreError>;
  cursors: KeyedRegisterOperations<SupervisorEventCursorDocument, SupervisorEventStoreError>;
  now: () => Date;
}): Pick<SupervisorEventPort, "advanceCursor" | "readCursor"> {
  const importedThen = async <Answer>({
    home,
    name,
    run,
  }: {
    home: string;
    name: string;
    run: () => Promise<Result<Answer, SupervisorEventStoreError>>;
  }): Promise<Result<Answer, SupervisorEventStoreError>> => {
    const usable = usableCursorName({ name });
    if (usable.isErr()) {
      return err(usable.error);
    }
    const imported = await ledger.maxSeq({ home });
    return imported.isErr() ? err(imported.error) : run();
  };
  return {
    advanceCursor: ({ home, name, afterSeq, expectedRevision }) =>
      importedThen({
        home,
        name,
        run: async () => {
          const document = { afterSeq, recordedAtIso: now().toISOString() };
          const written =
            expectedRevision === undefined
              ? await cursors.insertIfAbsent({ document, home, key: name })
              : await cursors.compareAndSet({ document, expectedRevision, home, key: name });
          return written.map((row) => ({ revision: row.revision }));
        },
      }),
    readCursor: ({ home, name }) =>
      importedThen({
        home,
        name,
        run: async () =>
          (await cursors.get({ home, key: name })).map((row) =>
            row === undefined ? undefined : { afterSeq: row.document.afterSeq, revision: row.revision },
          ),
      }),
  };
}

/**
 * The port over whichever ledger and cursor register it is handed — production's or a unit test's in-memory ones.
 *
 * @param ledger the `supervisor-events` ledger
 * @param cursors the `supervisor-event-cursors` register
 * @param now the clock a recorded cursor is stamped with
 * @returns the port
 */
export function supervisorEventPortOver({
  ledger,
  cursors,
  now,
}: {
  ledger: LedgerOperations<SupervisorEventStoreError>;
  cursors: KeyedRegisterOperations<SupervisorEventCursorDocument, SupervisorEventStoreError>;
  now: () => Date;
}): SupervisorEventPort {
  return {
    ...cursorOperations({ cursors, ledger, now }),
    append: ({ home, event }) =>
      ledger.append({ home, line: supervisorEventLine({ event }), stream: STREAM, uniqueKey: undefined }),
    readAfter: async ({ home, afterSeq, limit }) => {
      const max = await ledger.maxSeq({ home });
      if (max.isErr()) {
        return err(max.error);
      }
      const gap = afterSeq > max.value;
      const startSeq = gap ? 0 : afterSeq;
      const lines = await ledger.readAfter({ afterSeq: startSeq, home, limit, stream: STREAM });
      return lines.map((read) => decodeSupervisorLines({ gap, lines: read, startSeq }));
    },
    readTail: async ({ home, limit }) =>
      (await ledger.readTail({ home, limit, stream: STREAM })).map((lines) =>
        decodeSupervisorLines({ gap: false, lines, startSeq: 0 }),
      ),
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port every publisher and `events tail` is handed
 */
export function supervisorEventPort(): SupervisorEventPort {
  return supervisorEventPortOver({
    cursors: keyedRegister({
      seams: productionKeyedRegisterSeams({
        decodeStored: decodeSupervisorEventCursor,
        errors: SUPERVISOR_CURSOR_ERRORS,
        readImport: refuseCursorImportOutsideStream,
        register: "supervisor-event-cursors",
      }),
    }),
    ledger: ledgerRegister({
      seams: productionLedgerSeams({
        companion: { readCursors: readRetiredSupervisorCursors, register: "supervisor-event-cursors" },
        errors: SUPERVISOR_EVENT_LEDGER_ERRORS,
        importFiles: supervisorEventImportFiles,
        ledger: "supervisor-events",
      }),
    }),
    now: () => new Date(),
  });
}

/**
 * Publish an event WITHOUT letting a failure sink the caller.
 *
 * The stream is an observability surface bolted beside real work: a listener death-watch tick that refused to journal
 * a death because the store was down would be strictly worse than one that carried on. So a failure is narrated to the
 * caller as a sentence and the caller decides — and every caller in this repository decides to keep going. That is
 * write tolerance, not a read fallback: nothing is written anywhere else instead.
 *
 * @param events the stream's port
 * @param event the event to publish
 * @param home the Slopweaver home
 * @returns the failure sentence, or `undefined` when the append succeeded
 */
export async function publishSupervisorEvent({
  events,
  event,
  home,
}: {
  events: SupervisorEventPort;
  event: SupervisorEvent;
  home: string;
}): Promise<string | undefined> {
  const appended = await events.append({ event, home });
  return appended.isErr() ? appended.error.message : undefined;
}

/**
 * The newest events on the stream, for a caller that only needs to know what it just said — the listener's
 * death-watch tick, the standing-output edge detector. Bounded to {@link SUPERVISOR_TAIL_LINES} lines so a per-tick
 * cost does not grow with a stream that only ever grows.
 *
 * @param events the stream's port
 * @param home the Slopweaver home
 * @returns the decodable events among the newest lines, oldest first, or the refusal
 */
export async function readSupervisorEventsTail({
  events,
  home,
}: {
  events: SupervisorEventPort;
  home: string;
}): Promise<Result<readonly SupervisorEvent[], SupervisorEventStoreError>> {
  const read = await events.readTail({ home, limit: SUPERVISOR_TAIL_LINES });
  return read.isErr() ? err(read.error) : ok(read.value.entries.map((entry) => entry.event));
}
