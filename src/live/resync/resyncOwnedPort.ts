/**
 * The resync ownership record over the store — the `recipe-resync-owned` row of `singleton_register`
 * (`src/store/singletonRegister.ts`), read whole and replaced by compare-and-set.
 *
 * ## Read: the row, else the retired file once, else nothing owned
 *
 * A row present is decoded whole; a row that will not decode is `RESYNC_OWNED_INVALID`. No row imports
 * `live/recipe/resync-owned.json` ONCE when it is there (`./resyncOwnedHomeImport.ts`); a file that will not read
 * refuses. No row and no file is a fresh install that has owned nothing yet — `recipeIds: []`, `revision: undefined`.
 * An unreadable record is NEVER an empty set: read as one, every managed row would look like one nobody wrote, and a
 * retirement would leave the row it should have removed.
 *
 * ## Replace: one compare-and-set pinned to the revision read, never retried
 *
 * Both writers (`register-resyncs`, `automation retire`) hold the definition hold lock across read and replace, so a
 * conflict means a writer outside that lock — another checkout's vintage — moved the row, and refusing is right.
 */
import { err, ok, type Result } from "../../lib/result.js";
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterOperations,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../../store/singletonRegister.js";
import { type ResyncError, ResyncErrors } from "./outcome.js";
import { decodeResyncOwned, ownedDocumentOf, type ResyncOwnedDocument } from "./ownershipRecord.js";
import { resyncOwnedImport } from "./resyncOwnedHomeImport.js";

/** Where the stored row is said to live, in a refusal. */
const OWNED_STORE_SOURCE = "the store's recipe-resync-owned row";

/** The one door both writers and every reader of the ownership record go through. */
export interface ResyncOwnedPort {
  /** The owned ids, sorted, and the revision a replacement pins to (`undefined`: no row yet). */
  readonly read: (request: {
    readonly home: string;
  }) => Promise<Result<{ readonly recipeIds: readonly string[]; readonly revision: number | undefined }, ResyncError>>;
  /** Replace the whole set, pinned to the revision read. Never retried. */
  readonly replace: (request: {
    readonly home: string;
    readonly recipeIds: readonly string[];
    readonly expectedRevision: number | undefined;
  }) => Promise<Result<void, ResyncError>>;
}

/** The register seams the port runs over. */
export type ResyncOwnedSeams = SingletonRegisterSeams<ResyncOwnedDocument, ResyncError>;

/**
 * The seams every port shares bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function resyncOwnedDomainSeams(): Omit<ResyncOwnedSeams, "connect"> {
  return {
    decodeStored: ({ value }) => decodeResyncOwned({ source: OWNED_STORE_SOURCE, value }),
    errors: {
      revisionConflict: ({ expectedRevision }) =>
        ResyncErrors.storeRevisionConflict({ expectedRevision, key: "resync-owned", register: "resync-owned" }),
      storeUnavailable: ({ doing, reason }) =>
        ResyncErrors.storeUnavailable({ doing, reason, register: "resync-owned" }),
    },
    readImport: ({ home }) => resyncOwnedImport({ home }),
  };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function resyncOwnedPortOver({
  register,
}: {
  register: SingletonRegisterOperations<ResyncOwnedDocument, ResyncError>;
}): ResyncOwnedPort {
  return {
    read: async ({ home }) => {
      const read = await register.read({ home });
      if (read.isErr()) {
        return err(read.error);
      }
      if (read.value.document === undefined || read.value.revision === null) {
        return ok({ recipeIds: [], revision: undefined });
      }
      return ok({ recipeIds: read.value.document.recipeIds, revision: read.value.revision });
    },
    replace: async ({ home, recipeIds, expectedRevision }) => {
      let pinned: number | null = null;
      if (expectedRevision !== undefined) {
        pinned = expectedRevision;
      }
      const set = await register.compareAndSet({
        document: ownedDocumentOf({ recipeIds }),
        expectedRevision: pinned,
        home,
      });
      return set.map(() => undefined);
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port `register-resyncs` and `automation retire` are handed
 */
export function resyncOwnedPort(): ResyncOwnedPort {
  return resyncOwnedPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...resyncOwnedDomainSeams(), id: "recipe-resync-owned" }),
    }),
  });
}
