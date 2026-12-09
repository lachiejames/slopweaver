/**
 * The port shape the recipe's whole-document registers share — the team repository registry, the own-repository
 * history and the retirement registry, each one row of `singleton_register`: the document as it stands with the
 * revision a writer pins to, and a replace that is ONE compare-and-set, never retried.
 *
 * A writer reads, judges against what it read, and replaces at the revision it read; a conflict means another
 * writer landed first, and the caller refuses rather than re-judging blind. A store outage is the domain's own
 * refusal: no port here reads the retired file once the row exists, and none reads it at all on an outage.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { SingletonRegisterOperations } from "../../store/singletonRegister.js";

/** One whole-document register: read with its revision, replaced by one compare-and-set. */
export interface RecipeDocumentPort<Doc, E> {
  /** The document and its revision, both undefined when the register holds no row and there was no file to import. */
  readonly read: (request: {
    readonly home: string;
  }) => Promise<Result<{ readonly document: Doc | undefined; readonly revision: number | undefined }, E>>;
  /** Replace the document iff it is still at `expectedRevision` (undefined: iff no row exists yet). */
  readonly replace: (request: {
    readonly home: string;
    readonly document: Doc;
    readonly expectedRevision: number | undefined;
  }) => Promise<Result<void, E>>;
}

/**
 * The port over whichever singleton register operations it is handed — production's or a unit test's in-memory ones.
 *
 * @param register the register's read and compare-and-set
 * @returns the port
 */
export function recipeDocumentPortOver<Doc, E>({
  register,
}: {
  register: SingletonRegisterOperations<Doc, E>;
}): RecipeDocumentPort<Doc, E> {
  return {
    read: async ({ home }) => {
      const read = await register.read({ home });
      if (read.isErr()) {
        return err(read.error);
      }
      let revision: number | undefined;
      if (read.value.revision !== null) {
        revision = read.value.revision;
      }
      return ok({ document: read.value.document, revision });
    },
    replace: async ({ home, document, expectedRevision }) => {
      let pinned: number | null = null;
      if (expectedRevision !== undefined) {
        pinned = expectedRevision;
      }
      const set = await register.compareAndSet({ document, expectedRevision: pinned, home });
      if (set.isErr()) {
        return err(set.error);
      }
      return ok(undefined);
    },
  };
}
