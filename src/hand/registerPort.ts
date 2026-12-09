/**
 * The one door the hand-step register is read and written through, and its orchestration over injected seams.
 *
 * The `hand_step_event` and `hand_step_line_retirement` tables are the authority (`../store/schema/handSteps.ts`).
 * The old `hand-steps/steps.jsonl` and its retirement sidecar are imported ONCE by the shared protocol in
 * `../store/registerImport.ts`, on the first operation of any connection, read or write — and because the register
 * is what waits on the owner's hands, the import is WITNESSED (`../store/witnessedJournal.ts`'s
 * `ensureWitnessedImport`): every later operation reads the old paths again, and a file changed since the import
 * refuses with `REGISTER_HOME_FILE_CHANGED` rather than silently losing what an old build appended there.
 *
 * The pictures its postings name live beside it in `hand_step_shot`: written only through a write's `shots`, in the
 * same transaction as the posting, and the old `hand-steps/shots/` blobs the register names imported once, under
 * their own marker, right after the register's own import (`./shotHomeImport.ts`).
 *
 * ## Never an empty answer for a failure
 *
 * This register's readers are a floating note and a push notification, so a store that cannot be reached is
 * `REGISTER_STORE_UNAVAILABLE` — never a file read, never "nothing is waiting on you" (AGENTS.md rule 6).
 *
 * ## One writer at a time, deciding against what is committed
 *
 * A write is a read-check-append: a duplicate id, a conflicting posting, a settling of nothing open, a row already
 * carded — each is judged against the whole register. So {@link HandRegisterPort.commit} hands its `decide` the
 * register as it stands under a transaction-scoped advisory lock and inserts whatever `decide` returns in that same
 * transaction. A refusal from `decide` writes nothing; a failed transaction is a typed refusal and is never retried.
 *
 * Every effect arrives through {@link HandRegisterSeams}, so a unit test drives every branch over a plain fake (a
 * seam, not a mock). The Postgres half and the production factory are `./registerStore.ts`.
 */
import { err, ok, type Result } from "#lib/result.js";

import {
  type ImportOnceRows,
  type ImportSource,
  type MarkedSource,
  overConnection,
  type StoreStepFailure,
} from "../store/registerImport.js";
import { ensureWitnessedImport } from "../store/witnessedJournal.js";

import { type HandStepError, HandStepErrors } from "./errors.js";
import {
  type HandImportRecord,
  type HomeFileHandRegister,
  handHomeFilePaths,
  handImportSource,
} from "./registerHomeFiles.js";
import { ensureHandShotsImported } from "./shotHomeImport.js";
import type { StoredHandRegister } from "./storedRegister.js";

/** A step's picture a write records: its exact bytes, named by their lowercase-hex SHA-256. */
export interface HandShotWrite {
  readonly sha256: string;
  readonly body: Buffer;
}

/** What a write inserts, beside the answer its caller gets back. */
export interface HandRegisterWrite<Answer> {
  readonly answer: Answer;
  /** Register lines to append, in order — each already read back through the register's own reader. */
  readonly lines: readonly string[];
  /** Retirement lines to record, in order. */
  readonly retirements: readonly string[];
  /**
   * Pictures to record in the same transaction as the lines, so a posting never names one that is not there. One
   * already held under its digest with exactly these bytes is kept; one held with any other bytes refuses the write.
   */
  readonly shots: readonly HandShotWrite[];
}

/** The decision a write makes against the register as the lock holds it. */
export type HandRegisterDecision<Answer, E> = (stored: StoredHandRegister) => Result<HandRegisterWrite<Answer>, E>;

/** The register's two operations, as one value a caller threads. */
export interface HandRegisterPort {
  /** The whole register, as one snapshot. */
  readonly read: (request: { readonly home: string }) => Promise<Result<StoredHandRegister, HandStepError>>;
  /** Decide against the register under the write lock, and insert what was decided — all or nothing. */
  readonly commit: <Answer, E>(request: {
    readonly home: string;
    readonly decide: HandRegisterDecision<Answer, E>;
  }) => Promise<Result<Answer, E | HandStepError>>;
}

/** The row operations one open connection offers, and the handle that closes it. */
export interface HandRegisterRows extends ImportOnceRows<HandImportRecord> {
  /** What the import recorded of the old files. */
  readonly markedSource: () => Promise<Result<MarkedSource | undefined, StoreStepFailure>>;
  /** Every line and retirement, in one snapshot. */
  readonly readAll: () => Promise<Result<StoredHandRegister, StoreStepFailure>>;
  /**
   * One locked read-decide-insert transaction: the outer result is the store's, the inner the decision's own — a
   * refused decision inserts nothing, and neither does a picture held under its digest with other bytes.
   */
  readonly write: <Answer, E>(request: {
    readonly decide: HandRegisterDecision<Answer, E>;
  }) => Promise<Result<Result<Answer, E | HandStepError>, StoreStepFailure>>;
  /** The old pictures' one-time import marker, and its claim (`./shotHomeImport.ts`). */
  readonly shotImport: ImportOnceRows<HandShotWrite>;
  readonly close: () => Promise<void>;
}

/** Every effect the register performs. */
export interface HandRegisterSeams {
  /** Open the store for one home, refusing with `REGISTER_STORE_UNAVAILABLE` when it cannot be. */
  readonly connect: (request: { readonly home: string }) => Promise<Result<HandRegisterRows, HandStepError>>;
  /** The strict read of the old files: for their import, and again for their witness. */
  readonly readHomeFiles: (request: { readonly home: string }) => Result<HomeFileHandRegister, HandStepError>;
  /** The old pictures the register names, read for their one import: a missing or corrupt one is simply absent. */
  readonly readHomeShots: (request: {
    readonly home: string;
    readonly digests: readonly string[];
  }) => Result<ImportSource<HandShotWrite>, HandStepError>;
}

/**
 * A store step that did not finish, as this register names it.
 *
 * @param failure what the step was for, and what the driver said
 * @returns the refusal
 */
function handStoreStepFailure(failure: StoreStepFailure): HandStepError {
  return HandStepErrors.registerStoreUnavailable({ doing: failure.doing, reason: failure.reason });
}

/**
 * Make the store the whole register over an open connection: the one-time import, then the witness check.
 *
 * @param home whose old files are the import source
 * @param rows the open connection
 * @param seams where the old files are read from
 * @returns nothing once the tables are the whole register, or the refusal
 */
async function ensureHandRegisterImported({
  home,
  rows,
  seams,
}: {
  home: string;
  rows: HandRegisterRows;
  seams: HandRegisterSeams;
}): Promise<Result<undefined, HandStepError>> {
  return ensureWitnessedImport({
    changed: () => HandStepErrors.registerHomeFileChanged({ path: handHomeFilePaths({ home }).register }),
    markerGone: () =>
      HandStepErrors.registerStoreUnavailable({
        doing: "read the hand-step import marker",
        reason: "the marker the import wrote is gone",
      }),
    readJournal: () => seams.readHomeFiles({ home }),
    rows,
    toSource: (homeFiles) => ok(handImportSource({ homeFiles })),
    unavailable: handStoreStepFailure,
  });
}

/**
 * Make the store whole before any operation: the register's import and witness first, then the old pictures that
 * register names — so a store PR 1 imported before pictures moved still gains them, on its next operation.
 *
 * @param home whose old files are the import source
 * @param rows the open connection
 * @param seams where the old files are read from
 * @returns nothing once the store is the whole register, or the refusal
 */
async function ensureHandStoreReady({
  home,
  rows,
  seams,
}: {
  home: string;
  rows: HandRegisterRows;
  seams: HandRegisterSeams;
}): Promise<Result<undefined, HandStepError>> {
  const ready = await ensureHandRegisterImported({ home, rows, seams });
  if (ready.isErr()) {
    return ready;
  }
  return ensureHandShotsImported({ home, rows, seams, unavailable: handStoreStepFailure });
}

/**
 * A hand-step register port whose authority is the store, over whichever seams it is handed.
 *
 * @param seams the effects — production's are `./registerStore.ts`'s
 * @returns the port
 */
export function storeHandRegisterPort({ seams }: { seams: HandRegisterSeams }): HandRegisterPort {
  return {
    commit: <Answer, E>({ home, decide }: { home: string; decide: HandRegisterDecision<Answer, E> }) =>
      overConnection<HandRegisterRows, Answer, E | HandStepError>({
        body: async (rows) => {
          const ready = await ensureHandStoreReady({ home, rows, seams });
          if (ready.isErr()) {
            return err(ready.error);
          }
          const written = await rows.write({ decide });
          if (written.isErr()) {
            return err(handStoreStepFailure(written.error));
          }
          return written.value;
        },
        connect: () => seams.connect({ home }),
        unavailable: handStoreStepFailure,
      }),
    read: ({ home }) =>
      overConnection({
        body: async (rows: HandRegisterRows) => {
          const ready = await ensureHandStoreReady({ home, rows, seams });
          if (ready.isErr()) {
            return err(ready.error);
          }
          return (await rows.readAll()).mapErr(handStoreStepFailure);
        },
        connect: () => seams.connect({ home }),
        unavailable: handStoreStepFailure,
      }),
  };
}
