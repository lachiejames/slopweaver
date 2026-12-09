/**
 * The merge hold over the store — the `github-merge-holds` row of `singleton_register`
 * (`src/store/singletonRegister.ts`), read whole and replaced by compare-and-set. Read by every landing verb and
 * written only by `github hold` / `github release` and the stale observation (`noteStaleHolds`).
 *
 * Every decision about a hold is a pure function in `./mergeHold.ts`; this module reads and replaces the document.
 *
 * ## Read: the row, else the retired file once, else nothing held
 *
 * A row present is decoded STRICTLY (`decodeMergeHoldDocument`): a row carrying an entry no hold verb can decode is
 * `MERGE_HOLD_INVALID`, never fewer holds. No row imports `$SLOPWEAVER_HOME/live/github/merge-hold.json` ONCE when it
 * is there (`./mergeHoldHomeImport.ts`); from then on that file is read by nothing. No row and no file is the
 * ordinary starting state — nothing is held — so a home that has never placed a hold is never refused for it.
 *
 * ## Replace: pinned to the revision the caller read, never retried
 *
 * A writer reads the holds and their revision, decides, and writes the whole set back pinned to that revision. A
 * conflict means another hold or release landed in between; it is `MERGE_HOLD_REVISION_CONFLICT` and the caller
 * refuses and says re-run, because re-judging against a register that moved is a decision, not a retry.
 *
 * ## A store outage is a refusal, never the file — and the landing verbs FAIL CLOSED on it
 *
 * Every store failure is `MERGE_HOLD_STORE_UNAVAILABLE`. `github merge`, `github enqueue` and `github lap` refuse on
 * it, and on `MERGE_HOLD_INVALID`: a hold that could not be read is a hold that cannot be shown not to stand. Before
 * the move an undecodable document read as "nothing held", which waved every landing through.
 */
import { err, ok, type Result } from "#lib/result.js";

import {
  productionSingletonRegisterSeams,
  type SingletonRegisterOperations,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../../store/singletonRegister.js";
import { type MergeHold, type MergeHoldDocument, mergeHoldDocument } from "./mergeHold.js";
import { decodeMergeHoldDocument } from "./mergeHoldDecode.js";
import { type MergeHoldStoreError, MergeHoldStoreErrors } from "./mergeHoldErrors.js";
import { readRetiredMergeHolds } from "./mergeHoldHomeImport.js";

/** How a refusal names the stored row, where a file refusal names its path. */
export const MERGE_HOLD_STORE_SOURCE = "store:github-merge-holds";

/** The holds as they stand, and the revision a writer pins to. */
export interface MergeHoldRead {
  readonly holds: readonly MergeHold[];
  /** Undefined when no row backs the read: a writer then expects to create it. */
  readonly revision: number | undefined;
}

/** The one door every reader and writer of the merge hold goes through. */
export interface MergeHoldPort {
  /** Every standing hold, and the revision they were read at. */
  readonly read: (request: { readonly home: string }) => Promise<Result<MergeHoldRead, MergeHoldStoreError>>;
  /** Replace the whole set of holds, iff the row is still at `expectedRevision`; never retried. */
  readonly replace: (request: {
    readonly home: string;
    readonly holds: readonly MergeHold[];
    readonly expectedRevision: number | undefined;
  }) => Promise<Result<void, MergeHoldStoreError>>;
}

/** The register seams the port runs over. */
export type MergeHoldSeams = SingletonRegisterSeams<MergeHoldDocument, MergeHoldStoreError>;

/**
 * The register seams every port shares bar the connection: the retired file's import, the strict decoder and the
 * errors.
 *
 * @returns the import read, decoder and error factories
 */
export function mergeHoldDomainSeams(): Omit<MergeHoldSeams, "connect"> {
  return {
    decodeStored: ({ value }) =>
      decodeMergeHoldDocument({ value }).mapErr((detail) =>
        MergeHoldStoreErrors.invalid({ detail, source: MERGE_HOLD_STORE_SOURCE }),
      ),
    errors: {
      revisionConflict: MergeHoldStoreErrors.revisionConflict,
      storeUnavailable: MergeHoldStoreErrors.storeUnavailable,
    },
    readImport: readRetiredMergeHolds,
  };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function mergeHoldPortOver({
  register,
}: {
  register: SingletonRegisterOperations<MergeHoldDocument, MergeHoldStoreError>;
}): MergeHoldPort {
  return {
    read: async ({ home }) => {
      const read = await register.read({ home });
      if (read.isErr()) {
        return err(read.error);
      }
      const { document, revision } = read.value;
      let holds: readonly MergeHold[] = [];
      if (document !== undefined) {
        holds = document.holds;
      }
      let pinned: number | undefined;
      if (revision !== null) {
        pinned = revision;
      }
      return ok({ holds, revision: pinned });
    },
    replace: async ({ home, holds, expectedRevision }) => {
      let expected: number | null = null;
      if (expectedRevision !== undefined) {
        expected = expectedRevision;
      }
      const set = await register.compareAndSet({
        document: mergeHoldDocument({ holds }),
        expectedRevision: expected,
        home,
      });
      return set.isErr() ? err(set.error) : ok(undefined);
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port every landing verb and `github hold` / `github release` are handed
 */
export function mergeHoldPort(): MergeHoldPort {
  return mergeHoldPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...mergeHoldDomainSeams(), id: "github-merge-holds" }),
    }),
  });
}

/**
 * Every hold standing in one home, without its revision — for a reader that will write nothing.
 *
 * @param holds the merge hold's port
 * @param home the Slopweaver home
 * @returns every standing hold, or the refusal a landing verb fails closed on
 */
export async function readMergeHolds({
  holds,
  home,
}: {
  holds: MergeHoldPort;
  home: string;
}): Promise<Result<readonly MergeHold[], MergeHoldStoreError>> {
  const read = await holds.read({ home });
  return read.isErr() ? err(read.error) : ok(read.value.holds);
}
