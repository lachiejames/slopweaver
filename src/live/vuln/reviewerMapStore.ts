/**
 * The reviewer map over the store — the `vuln-reviewers` row of `singleton_register`
 * (`../../store/singletonRegister.ts`), read whole and replaced whole by one compare-and-set.
 *
 * ## Read: the row, else the retired file once, else missing
 *
 * A row present is decoded whole; one that will not decode is `REVIEWER_MAP_INVALID` naming the row. No row
 * imports `live/vuln/reviewers.json` ONCE when it is there (`./reviewerMapHomeImport.ts`), and from then on that
 * file is read by nothing. No row and no file is `REVIEWER_MAP_MISSING`, which names the verb that sets one.
 *
 * ## Replace: one peek, one compare-and-set, never retried
 *
 * The owner hands over a WHOLE roster, so there is nothing to merge. The write pins to the revision a `peek`
 * reads — never the importing read, so a broken retired file can never stand between the owner and the verb that
 * replaces it, and a roster the owner sets wins over a file nobody imported yet. A conflict means another whole
 * roster landed first; it stands, and retrying would overwrite a newer word with an older one.
 *
 * ## A store outage is a refusal, never the file
 *
 * Every store failure is `REVIEWER_MAP_STORE_UNAVAILABLE`. Residue, stated: a row that will not decode cannot be
 * replaced through the generic register, which decodes before it exposes a revision. Nothing in this build writes
 * such a row.
 */
import { err, ok, type Result } from "#lib/result.js";

import {
  productionSingletonRegisterSeams,
  type SingletonRegisterOperations,
  type SingletonRegisterSeams,
  singletonRegister,
} from "../../store/singletonRegister.js";
import {
  decodeVulnReviewerMap,
  VULN_REVIEWERS_STORE_SOURCE,
  type VulnReviewerError,
  VulnReviewerErrors,
  type VulnReviewerMap,
} from "./reviewerMap.js";
import { readReviewerMapHomeImport } from "./reviewerMapHomeImport.js";

/** The one door every reader and the one writer of the reviewer map go through. */
export interface VulnReviewerPort {
  /** The roster whole, or why there is none to read. */
  readonly read: (request: { readonly home: string }) => Promise<Result<VulnReviewerMap, VulnReviewerError>>;
  /** Replace the roster whole: one peek, one compare-and-set, never retried. */
  readonly replace: (request: {
    readonly home: string;
    readonly map: VulnReviewerMap;
  }) => Promise<Result<void, VulnReviewerError>>;
}

/** The register seams the port runs over. */
export type VulnReviewerSeams = SingletonRegisterSeams<VulnReviewerMap, VulnReviewerError>;

/**
 * The register seams every port shares bar the connection: the retired file's import, the decoder and the errors.
 *
 * @returns the import read, decoder and error factories
 */
export function vulnReviewerDomainSeams(): Omit<VulnReviewerSeams, "connect"> {
  return {
    decodeStored: ({ value }) => decodeVulnReviewerMap({ source: VULN_REVIEWERS_STORE_SOURCE, value }),
    errors: {
      revisionConflict: VulnReviewerErrors.revisionConflict,
      storeUnavailable: VulnReviewerErrors.storeUnavailable,
    },
    readImport: readReviewerMapHomeImport,
  };
}

/**
 * The port over whichever register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's read, peek and compare-and-set
 * @returns the port
 */
export function vulnReviewerPortOver({
  register,
}: {
  register: SingletonRegisterOperations<VulnReviewerMap, VulnReviewerError>;
}): VulnReviewerPort {
  return {
    read: async ({ home }) => {
      const read = await register.read({ home });
      if (read.isErr()) {
        return err(read.error);
      }
      if (read.value.document === undefined) {
        return err(VulnReviewerErrors.missing());
      }
      return ok(read.value.document);
    },
    replace: async ({ home, map }) => {
      const peeked = await register.peek({ home });
      if (peeked.isErr()) {
        return err(peeked.error);
      }
      const set = await register.compareAndSet({ document: map, expectedRevision: peeked.value.revision, home });
      if (set.isErr()) {
        return err(set.error);
      }
      return ok(undefined);
    },
  };
}

/**
 * The production port: the store the home selects.
 *
 * @returns the port `vulnerability-fix digest` and `vulnerability-fix reviewers` are handed
 */
export function vulnReviewerPort(): VulnReviewerPort {
  return vulnReviewerPortOver({
    register: singletonRegister({
      seams: productionSingletonRegisterSeams({ ...vulnReviewerDomainSeams(), id: "vuln-reviewers" }),
    }),
  });
}
