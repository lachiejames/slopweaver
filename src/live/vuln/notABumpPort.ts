/**
 * The not-a-bump rulings over the store — the `vuln-not-a-bump` row of `singleton_register`
 * (`../../store/singletonRegister.ts`), one whole `{ entries }` document. The domain is `./notABumpStore.ts`.
 *
 * ## Read: the row, else the retired file once, else no rulings
 *
 * A row present is decoded whole; one that will not decode is `NOT_A_BUMP_UNREADABLE` naming the row. No row
 * imports `live/vuln/not-a-bump.json` ONCE (`./notABumpHomeImport.ts`) and that file is read by nothing afterwards.
 * No row and no file is no rulings — nobody has recorded one yet, the ONE absence read as empty.
 *
 * ## Recording: one lock, one read, a pure upsert, one compare-and-set
 *
 * The runtime operation lock `not-a-bump` stays, because the upsert is a judgement over every ruling: under it the
 * register is read, the ruling upserted by `(repo, package)` in memory, and the whole document written by ONE
 * compare-and-set pinned to the revision read. A conflict under the lock means another vintage wrote; it is
 * `NOT_A_BUMP_REVISION_CONFLICT`, refused and never retried.
 *
 * ## A store outage is a refusal, never the file
 *
 * Every store failure is `NOT_A_BUMP_STORE_UNAVAILABLE`, and the top-up refuses to plan on it rather than reading
 * no rulings: a planner that read an outage as empty would batch the very package a ruling keeps out.
 */
import { err, ok, type Result } from "#lib/result.js";

import { acquireOperationLock } from "../../admit/operationLock.js";
import {
  productionSingletonRegisterSeams,
  type SingletonRegisterOperations,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../../store/singletonRegister.js";
import { readNotABumpHomeImport } from "./notABumpHomeImport.js";
import {
  checkNotABumpRuling,
  decodeNotABumpDocument,
  type NotABumpDocument,
  type NotABumpError,
  NotABumpErrors,
  type NotABumpRuling,
  upsertNotABumpRuling,
  VULN_NOT_A_BUMP_STORE_SOURCE,
} from "./notABumpStore.js";

/** The one door the top-up's reads and `not-a-bump record`'s write go through. */
export interface NotABumpPort {
  /** Every ruling the installation holds; no row and no retired file is none. */
  readonly read: (request: { readonly home: string }) => Promise<Result<readonly NotABumpRuling[], NotABumpError>>;
  /** Record one ruling under the lock — one read, a pure upsert, one compare-and-set — and answer every ruling after. */
  readonly record: (request: {
    readonly home: string;
    readonly ruling: NotABumpRuling;
  }) => Promise<Result<readonly NotABumpRuling[], NotABumpError>>;
}

/** The register seams the port runs over. */
export type NotABumpSeams = SingletonRegisterSeams<NotABumpDocument, NotABumpError>;

/** The runtime operation lock every recorder takes: the upsert is a judgement over the whole document. */
const NOT_A_BUMP_LOCK_KEY = "not-a-bump";

/**
 * The register seams every port shares bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function notABumpDomainSeams(): Omit<NotABumpSeams, "connect"> {
  return {
    decodeStored: ({ value }) => decodeNotABumpDocument({ source: VULN_NOT_A_BUMP_STORE_SOURCE, value }),
    errors: { revisionConflict: NotABumpErrors.revisionConflict, storeUnavailable: NotABumpErrors.storeUnavailable },
    readImport: readNotABumpHomeImport,
  };
}

/** Under the lock: read, upsert in memory, one compare-and-set pinned to the revision read. */
async function upsertUnderLock({
  home,
  register,
  ruling,
}: {
  home: string;
  register: SingletonRegisterOperations<NotABumpDocument, NotABumpError>;
  ruling: NotABumpRuling;
}): Promise<Result<readonly NotABumpRuling[], NotABumpError>> {
  const read = await register.read({ home });
  if (read.isErr()) {
    return err(read.error);
  }
  const current = read.value.document === undefined ? [] : read.value.document.entries;
  const entries = upsertNotABumpRuling({ entries: current, ruling });
  const set = await register.compareAndSet({ document: { entries }, expectedRevision: read.value.revision, home });
  if (set.isErr()) {
    return err(set.error);
  }
  return ok(set.value.document.entries);
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function notABumpPortOver({
  register,
}: {
  register: SingletonRegisterOperations<NotABumpDocument, NotABumpError>;
}): NotABumpPort {
  return {
    read: async ({ home }) => {
      const read = await register.read({ home });
      if (read.isErr()) {
        return err(read.error);
      }
      return ok(read.value.document === undefined ? [] : read.value.document.entries);
    },
    record: async ({ home, ruling }) => {
      const checked = checkNotABumpRuling({ ruling });
      if (checked.isErr()) {
        return err(checked.error);
      }
      const lock = acquireOperationLock({ home, key: NOT_A_BUMP_LOCK_KEY, nowIso: ruling.recordedIso });
      if (lock.isErr()) {
        return err(NotABumpErrors.writeFailed({ why: `another recorder holds the lock: ${lock.error}` }));
      }
      try {
        return await upsertUnderLock({ home, register, ruling: checked.value });
      } finally {
        lock.value.release();
      }
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port `vulnerability-fix topup` and `not-a-bump record` are handed
 */
export function notABumpPort(): NotABumpPort {
  return notABumpPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...notABumpDomainSeams(), id: "vuln-not-a-bump" }),
    }),
  });
}
