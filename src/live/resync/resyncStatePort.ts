/**
 * The per-target resync outcomes over the store — the `recipe-resync-state` register of `keyed_register`
 * (`src/store/keyedRegister.ts`), one row per target keyed by its recipe id.
 *
 * ## Read: the row, imported once from the retired directory
 *
 * The first operation against an empty register imports `live/recipe/resync-state/` once
 * (`./resyncStateHomeImport.ts`); from then on that directory is read by nothing. A row that will not decode is that
 * target's `RESYNC_STATE_CORRUPT`, never a missing record.
 *
 * ## Write: one compare-and-set pinned to the revision read, never retried
 *
 * A writer reads the record (and its revision), folds its attempt over it (`./outcome.ts#nextResyncState`), and
 * writes once: an insert when it read no row, a compare-and-set otherwise. Another writer landing between the two is
 * `RESYNC_STATE_REVISION_CONFLICT` and nothing replays it — the record that landed first stands, and re-judging
 * against it is the caller's. Before the move this read-modify-write was unlocked and the later writer won silently;
 * the refusal is the behaviour change.
 *
 * ## A store outage is a refusal, never the directory
 *
 * Every store failure is `RESYNC_STATE_STORE_UNAVAILABLE`; nothing reads the retired files instead.
 */
import { err, ok, type Result } from "../../lib/result.js";
import {
  type KeyedRegisterOperations,
  type KeyedRegisterSeams,
  keyedRegister,
  productionKeyedRegisterSeams,
  type StoredKeyedDocument,
} from "../../store/keyedRegister.js";
import { type ResyncError, ResyncErrors, type ResyncState } from "./outcome.js";
import { decodeStoredResyncState, type ResyncStateReport, resyncStateSource } from "./outcomeStore.js";
import { resyncStateImport } from "./resyncStateHomeImport.js";

/** Rows read per page when every target's record is listed. */
const PAGE = 500;

/** The one door every reader and writer of a target's resync record goes through. */
export interface ResyncStatePort {
  /** One target's record with its revision, or `undefined` when it was never attempted. */
  readonly read: (request: {
    readonly home: string;
    readonly recipeId: string;
  }) => Promise<Result<StoredKeyedDocument<ResyncState> | undefined, ResyncError>>;
  /** Every target's trustworthy record, beside each row that will not decode. */
  readonly readAll: (request: { readonly home: string }) => Promise<Result<ResyncStateReport, ResyncError>>;
  /**
   * Record one target's state: an insert when `expectedRevision` is undefined (the writer read no row), a
   * compare-and-set otherwise. Never retried.
   */
  readonly write: (request: {
    readonly home: string;
    readonly state: ResyncState;
    readonly expectedRevision: number | undefined;
  }) => Promise<Result<void, ResyncError>>;
}

/** The register seams the port runs over. */
export type ResyncStateSeams = KeyedRegisterSeams<ResyncState, ResyncError>;

/**
 * The seams every port shares bar the connection: the retired directory's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function resyncStateDomainSeams(): Omit<ResyncStateSeams, "connect"> {
  return {
    decodeStored: ({ key, value }) => decodeStoredResyncState({ key, value }),
    errors: {
      alreadyExists: ({ key }) =>
        ResyncErrors.storeRevisionConflict({ expectedRevision: 0, key, register: "resync-state" }),
      importUnreadable: ({ source, detail }) =>
        ResyncErrors.storeImportUnreadable({ detail, register: "resync-state", source }),
      invalid: ({ key, detail }) =>
        ResyncErrors.stateCorrupt({ detail, path: resyncStateSource({ recipeId: key }), recipeId: key }),
      revisionConflict: ({ key, expectedRevision }) =>
        ResyncErrors.storeRevisionConflict({ expectedRevision, key, register: "resync-state" }),
      storeUnavailable: ({ doing, reason }) =>
        ResyncErrors.storeUnavailable({ doing, reason, register: "resync-state" }),
    },
    readImport: ({ home }) => resyncStateImport({ home }),
  };
}

/**
 * Every row of the register, page by page, each decoded on its own.
 *
 * @param register the register's operations
 * @param home the state home
 * @returns the report, or the failure that stopped the listing
 */
async function listedReport({
  register,
  home,
}: {
  register: KeyedRegisterOperations<ResyncState, ResyncError>;
  home: string;
}): Promise<Result<ResyncStateReport, ResyncError>> {
  const states = new Map<string, ResyncState>();
  const corrupt: ResyncError[] = [];
  let afterKey: string | undefined;
  for (;;) {
    const page = await register.list({ afterKey, home, keyPrefix: undefined, limit: PAGE });
    if (page.isErr()) {
      return err(page.error);
    }
    for (const row of page.value) {
      if (row.decoded.isErr()) {
        corrupt.push(row.decoded.error);
      } else {
        states.set(row.key, row.decoded.value.document);
      }
    }
    if (page.value.length < PAGE) {
      return ok({ corrupt, states });
    }
    afterKey = page.value.at(-1)!.key;
  }
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's reads and writes
 * @returns the port
 */
export function resyncStatePortOver({
  register,
}: {
  register: KeyedRegisterOperations<ResyncState, ResyncError>;
}): ResyncStatePort {
  return {
    read: ({ home, recipeId }) => register.get({ home, key: recipeId }),
    readAll: ({ home }) => listedReport({ home, register }),
    write: async ({ home, state, expectedRevision }) => {
      const written =
        expectedRevision === undefined
          ? await register.insertIfAbsent({ document: state, home, key: state.recipeId })
          : await register.compareAndSet({ document: state, expectedRevision, home, key: state.recipeId });
      return written.map(() => undefined);
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port every resync reader and writer is handed
 */
export function resyncStatePort(): ResyncStatePort {
  return resyncStatePortOver({
    register: keyedRegister({
      seams: productionKeyedRegisterSeams({ ...resyncStateDomainSeams(), register: "recipe-resync-state" }),
    }),
  });
}
