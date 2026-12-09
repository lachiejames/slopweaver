/**
 * The firing-posting records in the store — the `recipe-postings` register of `keyed_register`, one row per firing
 * keyed by its `slotAttemptKey` (the retired file's own name, so the one-time import from
 * `live/recipe/postings/` in `./slotAttemptHomeImport.ts` is a rename-free copy).
 *
 * Last write wins, as it did on disk, but each write is ONE statement: an insert when the firing has no row, a
 * compare-and-set on the revision just read when it has one. A miss is `POSTING_REVISION_CONFLICT`, never retried.
 * A store outage is `POSTING_STORE_UNAVAILABLE` and never reads the retired directory.
 */
import { err, ok, type Result } from "#lib/result.js";

import {
  type KeyedRegisterOperations,
  type KeyedRegisterSeams,
  keyedRegister,
  productionKeyedRegisterSeams,
} from "../../store/keyedRegister.js";
import type { RecipeError } from "./errors.js";
import { type FiringPosting, postingOf } from "./postingLedger.js";
import { readPostingImport } from "./slotAttemptHomeImport.js";
import { slotAttemptKey } from "./slotKey.js";
import { recipeStoreErrors } from "./storeErrors.js";

/** The posting register's one door. */
export interface FiringPostingPort {
  /** Record one firing's confirmed post: create its row, or replace it by compare-and-set. */
  readonly record: (request: {
    readonly home: string;
    readonly posting: FiringPosting;
  }) => Promise<Result<void, RecipeError>>;
  /** One firing's posting, `undefined` when that firing recorded none. */
  readonly read: (request: {
    readonly home: string;
    readonly recipeId: string;
    readonly slotIso: string;
  }) => Promise<Result<FiringPosting | undefined, RecipeError>>;
  /**
   * Every posting, in key order, each decoded on its own — what the Automations page reads ONCE per status read
   * rather than once per firing it shows.
   */
  readonly scan: (request: {
    readonly home: string;
  }) => Promise<
    Result<readonly { readonly key: string; readonly posting: Result<FiringPosting, RecipeError> }[], RecipeError>
  >;
}

/** How many rows one page of a scan reads. */
const SCAN_PAGE_SIZE = 500;

/** The register operations the port is written over. */
export type FiringPostingRegister = KeyedRegisterOperations<FiringPosting, RecipeError>;

const POSTING_ERRORS = recipeStoreErrors({ register: "postings" });

/**
 * Decode one stored posting, refusing one that is not a posting or that sits under another firing's key.
 *
 * @param key the row's key
 * @param value the stored document
 * @returns the posting, or `POSTING_INVALID`
 */
function decodeStoredPosting({ key, value }: { key: string; value: unknown }): Result<FiringPosting, RecipeError> {
  const posting = postingOf({ value });
  if (posting === undefined) {
    return err(POSTING_ERRORS.invalid({ detail: "not a firing posting", key }));
  }
  if (slotAttemptKey({ recipeId: posting.recipeId, slotIso: posting.slotIso }) !== key) {
    return err(POSTING_ERRORS.invalid({ detail: "holds another firing's posting", key }));
  }
  return ok(posting);
}

/**
 * The register seams every port shares bar the connection: the one-time import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function firingPostingDomainSeams(): Omit<KeyedRegisterSeams<FiringPosting, RecipeError>, "connect"> {
  return {
    decodeStored: decodeStoredPosting,
    errors: POSTING_ERRORS,
    readImport: ({ home }) => readPostingImport({ home }).mapErr((problem) => POSTING_ERRORS.importUnreadable(problem)),
  };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's operations
 * @returns the port
 */
export function firingPostingPortOver({ register }: { register: FiringPostingRegister }): FiringPostingPort {
  return {
    read: async ({ home, recipeId, slotIso }) => {
      const read = await register.get({ home, key: slotAttemptKey({ recipeId, slotIso }) });
      return read.map((stored) => stored?.document);
    },
    record: async ({ home, posting }) => {
      const key = slotAttemptKey({ recipeId: posting.recipeId, slotIso: posting.slotIso });
      const current = await register.get({ home, key });
      if (current.isErr()) {
        return err(current.error);
      }
      const written =
        current.value === undefined
          ? await register.insertIfAbsent({ document: posting, home, key })
          : await register.compareAndSet({ document: posting, expectedRevision: current.value.revision, home, key });
      return written.map(() => undefined);
    },
    scan: async ({ home }) => {
      const rows: { readonly key: string; readonly posting: Result<FiringPosting, RecipeError> }[] = [];
      let afterKey: string | undefined;
      for (;;) {
        const page = await register.list({ afterKey, home, keyPrefix: undefined, limit: SCAN_PAGE_SIZE });
        if (page.isErr()) {
          return err(page.error);
        }
        for (const row of page.value) {
          rows.push({ key: row.key, posting: row.decoded.map((stored) => stored.document) });
        }
        if (page.value.length < SCAN_PAGE_SIZE) {
          return ok(rows);
        }
        afterKey = page.value.at(-1)!.key;
      }
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port the executor and the Automations page are handed through `recipeStorePorts()`
 */
export function firingPostingPort(): FiringPostingPort {
  return firingPostingPortOver({
    register: keyedRegister({
      seams: productionKeyedRegisterSeams({ ...firingPostingDomainSeams(), register: "recipe-postings" }),
    }),
  });
}
