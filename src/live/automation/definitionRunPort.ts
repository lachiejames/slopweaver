/**
 * The definition-runs register over the store — the `recipe-definition-runs` row of `singleton_register`
 * (`src/store/singletonRegister.ts`), read whole and replaced by one compare-and-set.
 *
 * ## Read: the row, else the retired file once, else empty
 *
 * A row present is decoded whole (`./definitionRunStore.ts#decodeRecipeDefinitionRunsDocument`); one that will not
 * decode refuses with the same `RUNS_FILE_WRONG_SCHEMA` / `RUNS_MAP_MISSING` / `RUN_ENTRY_UNREADABLE` the file did,
 * never an empty map. No row imports the retired `live/recipe/definition-runs.json` ONCE
 * (`./definitionRunHomeImport.ts`); no row and no file is an empty map — every row due for the first time.
 *
 * ## Record: one lock, one read, one merge, ONE compare-and-set
 *
 * **The merge happens HERE, at write time, against the stored row — never against a map the caller read
 * earlier.** MEASURED on the file this row replaced: writing the tick's start-of-run snapshot as `{...runs, [id]:
 * run}` over the whole file silently erased every stamp a concurrent tick had written in between. knock-alerts,
 * growth-ops and integrity-audit were all stamped within the same minute and read `due: false`; hours later all
 * three were gone from a 43-row file with `lastRunAtIso` null. A dropped stamp makes the row due again, and for an
 * `alert-summary` row the next tick posts the card a SECOND time.
 *
 * So the read and the compare-and-set are one critical section under {@link RECIPE_DEFINITION_RUNS_LOCK_KEY}, and
 * the compare-and-set pins the revision that read saw. A conflict under the lock means a writer of another vintage
 * moved the row; it is `RUNS_REVISION_CONFLICT` and is NEVER retried — re-judging against a register that moved is
 * the caller's. The lock is the innermost one this repository takes — nothing is acquired while it is held — and no
 * caller holds another one ACROSS it either, so it can never be half of a cycle. `recipe-slot-attempts`
 * (`./slotLedger.ts`) is the only other lock on this path, and `cli/commands/automation/slotRun.ts` takes and
 * releases it through the ledger's own verbs BEFORE reaching here, never nested around this call.
 *
 * A row that will not decode REFUSES rather than being overwritten with this one entry: replacing it would turn
 * one corrupt document into 42 rows that never ran, and re-run every one of them.
 *
 * ## A store outage is a refusal, never the file
 *
 * Every store failure is `RUNS_STORE_UNAVAILABLE`; a lock this call could not take is reported the same way,
 * because a lock it could not take is a write it could not make.
 */
import { sleepSync } from "#lib/sleepSync.js";

import { acquireOperationLock, type OperationLockResult } from "../../admit/operationLock.js";
import { err, ok, type Result } from "../../lib/result.js";
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterOperations,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../../store/singletonRegister.js";
import { readRetiredDefinitionRuns } from "./definitionRunHomeImport.js";
import {
  decodeRecipeDefinitionRunsDocument,
  mergeRecipeDefinitionRun,
  RECIPE_DEFINITION_RUNS_SCHEMA_VERSION,
  type RecipeDefinitionRun,
  type RecipeDefinitionRuns,
  type RecipeDefinitionRunsDocument,
} from "./definitionRunStore.js";
import type { RecipeError } from "./errors.js";
import { recipeStoreErrors } from "./storeErrors.js";

/** What a refusal names as the source of a stored row that will not decode. */
export const DEFINITION_RUNS_STORE_SOURCE = "the store's recipe-definition-runs row";

/** The one lock key serialising every read-modify-write of the runs register, whatever verb is doing it. */
export const RECIPE_DEFINITION_RUNS_LOCK_KEY = "recipe-definition-runs";

/** How many times a busy lock is retried before the stamp is reported lost. See {@link acquireRunsLock}. */
const MAX_LOCK_ATTEMPTS = 5;

/** The pause before retrying a busy lock, doubled each attempt; a holder is gone in single-digit milliseconds. */
const FIRST_LOCK_RETRY_MS = 5;

/** Ceiling on that pause, so five attempts span ~155ms rather than growing without bound. */
const MAX_LOCK_RETRY_MS = 80;

/** The one door every reader and the one writer of the definition-runs register go through. */
export interface DefinitionRunPort {
  /** Every row's last run; an empty map when nothing ever ran. */
  readonly read: (request: { readonly home: string }) => Promise<Result<RecipeDefinitionRuns, RecipeError>>;
  /** Merge one row's run into the register under the runs lock: one read, one compare-and-set, never retried. */
  readonly record: (request: {
    readonly home: string;
    readonly nowIso: string;
    readonly recipeId: string;
    readonly run: RecipeDefinitionRun;
  }) => Promise<Result<void, RecipeError>>;
}

/** The register seams the port runs over. */
export type DefinitionRunSeams = SingletonRegisterSeams<RecipeDefinitionRunsDocument, RecipeError>;

/**
 * Take the runs lock, retrying a BUSY one a bounded number of times rather than giving up on the first refusal.
 *
 * `acquireOperationLock` refuses immediately while another live holder has it. A refused stamp is a LOST stamp,
 * which puts the row straight back to due and posts the card a second time — so this waits out the holder, which
 * it can afford because the section waited on is one small read and one compare-and-set.
 *
 * @param home the state home the lock lives under
 * @param nowIso the instant the attempt is judged at, for the lock's own staleness check
 * @returns the held lock, or the last refusal after every attempt
 */
function acquireRunsLock({ home, nowIso }: { home: string; nowIso: string }): OperationLockResult {
  let waitMs = FIRST_LOCK_RETRY_MS;
  let last = acquireOperationLock({ home, key: RECIPE_DEFINITION_RUNS_LOCK_KEY, nowIso });
  for (let attempt = 1; attempt < MAX_LOCK_ATTEMPTS && last.isErr(); attempt += 1) {
    sleepSync({ ms: waitMs });
    waitMs = Math.min(waitMs * 2, MAX_LOCK_RETRY_MS);
    last = acquireOperationLock({ home, key: RECIPE_DEFINITION_RUNS_LOCK_KEY, nowIso });
  }
  return last;
}

/**
 * The register seams every port shares bar the connection: the one-time import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function definitionRunDomainSeams(): Omit<DefinitionRunSeams, "connect"> {
  return {
    decodeStored: ({ value }) => decodeRecipeDefinitionRunsDocument({ source: DEFINITION_RUNS_STORE_SOURCE, value }),
    errors: recipeStoreErrors({ register: "definition-runs" }),
    readImport: ({ home }) => readRetiredDefinitionRuns({ home }),
  };
}

/** The locked read, merge and compare-and-set of one row's run. */
async function recordUnderLock({
  register,
  home,
  recipeId,
  run,
}: {
  register: SingletonRegisterOperations<RecipeDefinitionRunsDocument, RecipeError>;
  home: string;
  recipeId: string;
  run: RecipeDefinitionRun;
}): Promise<Result<void, RecipeError>> {
  const read = await register.read({ home });
  if (read.isErr()) {
    return err(read.error);
  }
  const stored = read.value.document === undefined ? {} : read.value.document.runs;
  const document: RecipeDefinitionRunsDocument = {
    runs: { ...stored, [recipeId]: mergeRecipeDefinitionRun({ arriving: run, stored: stored[recipeId] }) },
    schemaVersion: RECIPE_DEFINITION_RUNS_SCHEMA_VERSION,
  };
  const set = await register.compareAndSet({ document, expectedRevision: read.value.revision, home });
  if (set.isErr()) {
    return err(set.error);
  }
  return ok(undefined);
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function definitionRunPortOver({
  register,
}: {
  register: SingletonRegisterOperations<RecipeDefinitionRunsDocument, RecipeError>;
}): DefinitionRunPort {
  const errors = recipeStoreErrors({ register: "definition-runs" });
  return {
    read: async ({ home }) => {
      const read = await register.read({ home });
      if (read.isErr()) {
        return err(read.error);
      }
      if (read.value.document === undefined) {
        return ok({});
      }
      return ok(read.value.document.runs);
    },
    record: async ({ home, nowIso, recipeId, run }) => {
      const lock = acquireRunsLock({ home, nowIso });
      if (lock.isErr()) {
        return err(
          errors.storeUnavailable({ doing: `take the ${RECIPE_DEFINITION_RUNS_LOCK_KEY} lock`, reason: lock.error }),
        );
      }
      try {
        return await recordUnderLock({ home, recipeId, register, run });
      } finally {
        lock.value.release();
      }
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port every recipe verb reads and the slot settle writes
 */
export function definitionRunPort(): DefinitionRunPort {
  return definitionRunPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...definitionRunDomainSeams(), id: "recipe-definition-runs" }),
    }),
  });
}
