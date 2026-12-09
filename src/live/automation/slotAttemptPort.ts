/**
 * The slot ledger in the store — the `recipe-slot-attempts` register of `keyed_register`
 * (`src/store/keyedRegister.ts`), one row per cadence firing keyed by `slotAttemptKey({ recipeId, slotIso })`.
 *
 * This is the exactly-once guard's storage, so its contract is narrow on purpose: a read carries the row's
 * REVISION, and every change is ONE statement pinned to it — an insert-if-absent for a firing nothing has taken, a
 * compare-and-set for one that moved on, a compare-and-delete for a give-back. None is retried: a write that finds
 * the row moved is `SLOT_REVISION_CONFLICT`, and the caller (`./slotLedger.ts`, under its `recipe-slot-attempts`
 * lock) refuses rather than re-judging, because a conflict under that lock means another vintage of this code wrote.
 *
 * A stored row this build cannot read is `SLOT_UNREADABLE`, never "never attempted" — reading a corrupt row as an
 * open firing would run it a second time. A store outage is `SLOT_STORE_UNAVAILABLE`, and NOTHING reads the retired
 * `live/recipe/slot-attempts/` directory in its place: it is imported once (`./slotAttemptHomeImport.ts`) and never
 * opened again.
 */
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

import {
  type KeyedRegisterOperations,
  type KeyedRegisterSeams,
  keyedRegister,
  productionKeyedRegisterSeams,
  type StoredKeyedDocument,
} from "../../store/keyedRegister.js";
import type { RecipeSlotAttempt } from "./slotAttempt.js";
import { attemptOf } from "./slotAttemptCodec.js";
import { type RecipeSlotAttemptError, RecipeSlotAttemptErrors } from "./slotAttemptErrors.js";
import { readSlotAttemptImport } from "./slotAttemptHomeImport.js";
import { slotAttemptKey } from "./slotKey.js";

/** How many rows one page of a scan reads. */
const SCAN_PAGE_SIZE = 500;

/** One scanned row: its key and its decoded attempt, or why that one row would not read. */
export interface ScannedSlotAttempt {
  readonly key: string;
  readonly attempt: Result<RecipeSlotAttempt, RecipeSlotAttemptError>;
}

/** The slot ledger's one door. */
export interface RecipeSlotAttemptPort {
  /** One firing's row with its revision, `undefined` when that firing was never attempted. */
  readonly read: (request: {
    readonly home: string;
    readonly recipeId: string;
    readonly slotIso: string;
  }) => Promise<Result<StoredKeyedDocument<RecipeSlotAttempt> | undefined, RecipeSlotAttemptError>>;
  /**
   * Write one firing's row: `expectedRevision: null` creates it (insert-if-absent), a number replaces the row only
   * while it is still at that revision. Either miss is `SLOT_REVISION_CONFLICT`, never retried.
   */
  readonly compareAndSet: (request: {
    readonly home: string;
    readonly attempt: RecipeSlotAttempt;
    readonly expectedRevision: number | null;
  }) => Promise<Result<StoredKeyedDocument<RecipeSlotAttempt>, RecipeSlotAttemptError>>;
  /** Remove one firing's row while it is still at `expectedRevision`; a miss is `SLOT_REVISION_CONFLICT`. */
  readonly release: (request: {
    readonly home: string;
    readonly recipeId: string;
    readonly slotIso: string;
    readonly expectedRevision: number;
  }) => Promise<Result<void, RecipeSlotAttemptError>>;
  /** Every row, in key order, each decoded on its own so one bad row is reported beside the good ones. */
  readonly scan: (request: { readonly home: string }) => Promise<Result<readonly ScannedSlotAttempt[], RecipeSlotAttemptError>>;
}

/** The register operations the port is written over. */
export type SlotAttemptRegister = KeyedRegisterOperations<RecipeSlotAttempt, RecipeSlotAttemptError>;

/** A stored value's string field, or `fallback` when it carries none. */
function storedField({ value, field, absent }: { value: unknown; field: string; absent: string }): string {
  if (isRecord(value) && typeof value[field] === "string") {
    return value[field];
  }
  return absent;
}

/**
 * Decode one stored row, refusing a row that is not one this build writes or that sits under another firing's key.
 *
 * @param key the row's key
 * @param value the stored document
 * @returns the attempt, or `SLOT_UNREADABLE` naming the row
 */
export function decodeStoredSlotAttempt({
  key,
  value,
}: {
  key: string;
  value: unknown;
}): Result<RecipeSlotAttempt, RecipeSlotAttemptError> {
  const recipeId = storedField({ absent: `(row ${key})`, field: "recipeId", value });
  const slotIso = storedField({ absent: "(unknown slot)", field: "slotIso", value });
  const attempt = attemptOf({ value });
  if (attempt === undefined) {
    return err(
      RecipeSlotAttemptErrors.unreadable({
        reason: `slot row ${key} is not a slot row this build writes`,
        recipeId,
        slotIso,
      }),
    );
  }
  if (slotAttemptKey({ recipeId: attempt.recipeId, slotIso: attempt.slotIso }) !== key) {
    return err(
      RecipeSlotAttemptErrors.unreadable({
        reason: `slot row ${key} holds another firing's attempt`,
        recipeId,
        slotIso,
      }),
    );
  }
  return ok(attempt);
}

/**
 * The register seams every port shares bar the connection: the one-time import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function slotAttemptDomainSeams(): Omit<KeyedRegisterSeams<RecipeSlotAttempt, RecipeSlotAttemptError>, "connect"> {
  return {
    decodeStored: decodeStoredSlotAttempt,
    errors: {
      // A create that lost is the same fact as a replace that lost: another writer got to the firing first.
      alreadyExists: ({ key }) => RecipeSlotAttemptErrors.revisionConflict({ expectedRevision: 0, key }),
      importUnreadable: RecipeSlotAttemptErrors.importUnreadable,
      invalid: ({ key, detail }) =>
        RecipeSlotAttemptErrors.unreadable({ reason: detail, recipeId: `(row ${key})`, slotIso: "(unknown slot)" }),
      revisionConflict: RecipeSlotAttemptErrors.revisionConflict,
      storeUnavailable: RecipeSlotAttemptErrors.storeUnavailable,
    },
    readImport: ({ home }) =>
      readSlotAttemptImport({ home }).mapErr((problem) => RecipeSlotAttemptErrors.importUnreadable(problem)),
  };
}

/**
 * Every row of the register, page by page.
 *
 * @param register the register operations
 * @param home the state home
 * @returns every row in key order, or the refusal
 */
async function scanAll({
  register,
  home,
}: {
  register: SlotAttemptRegister;
  home: string;
}): Promise<Result<readonly ScannedSlotAttempt[], RecipeSlotAttemptError>> {
  const rows: ScannedSlotAttempt[] = [];
  let afterKey: string | undefined;
  for (;;) {
    const page = await register.list({ afterKey, home, keyPrefix: undefined, limit: SCAN_PAGE_SIZE });
    if (page.isErr()) {
      return err(page.error);
    }
    for (const row of page.value) {
      rows.push({ attempt: row.decoded.map((stored) => stored.document), key: row.key });
    }
    if (page.value.length < SCAN_PAGE_SIZE) {
      return ok(rows);
    }
    afterKey = page.value.at(-1)!.key;
  }
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's operations
 * @returns the port
 */
export function recipeSlotAttemptPortOver({ register }: { register: SlotAttemptRegister }): RecipeSlotAttemptPort {
  return {
    compareAndSet: ({ home, attempt, expectedRevision }) => {
      const key = slotAttemptKey({ recipeId: attempt.recipeId, slotIso: attempt.slotIso });
      if (expectedRevision === null) {
        return register.insertIfAbsent({ document: attempt, home, key });
      }
      return register.compareAndSet({ document: attempt, expectedRevision, home, key });
    },
    read: async ({ home, recipeId, slotIso }) => {
      const read = await register.get({ home, key: slotAttemptKey({ recipeId, slotIso }) });
      if (read.isErr() && read.error.code === "SLOT_UNREADABLE") {
        // Named by the firing the caller asked about, exactly as the file read named it.
        return err(RecipeSlotAttemptErrors.unreadable({ reason: read.error.reason, recipeId, slotIso }));
      }
      return read;
    },
    release: ({ home, recipeId, slotIso, expectedRevision }) =>
      register.compareAndDelete({ expectedRevision, home, key: slotAttemptKey({ recipeId, slotIso }) }),
    scan: ({ home }) => scanAll({ home, register }),
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port every slot-ledger caller is handed through `recipeStorePorts()`
 */
export function recipeSlotAttemptPort(): RecipeSlotAttemptPort {
  return recipeSlotAttemptPortOver({
    register: keyedRegister({
      seams: productionKeyedRegisterSeams({ ...slotAttemptDomainSeams(), register: "recipe-slot-attempts" }),
    }),
  });
}
