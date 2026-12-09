/**
 * A singleton register whose one-time import ALWAYS answers a document, read and changed as one value.
 *
 * `./singletonRegister.ts` leaves a register with no row and no retired file rowless, so loading new code never
 * adopts state. The small hand-step registers want the opposite on purpose: their import answers a canonical EMPTY
 * document when the retired file is absent, so the first read creates revision 1 and an old file that a build from
 * before the move writes LATER is never read again — it cannot become the authority by appearing after the row.
 * Given that, a read always lands on a row, and this module turns the generic snapshot into a document and revision
 * that are both present, refusing (never defaulting) on the one shape the import rules out.
 *
 * A change is ONE read and at most ONE compare-and-set: the caller's pure `change` decides from the document it read
 * what to write and what to answer, a change that writes nothing opens no second connection, and a conflict is the
 * domain's revision-conflict error, returned and never retried — re-judging against a register that moved is the
 * caller's decision, not this module's.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { SingletonRegisterErrorFactories, SingletonRegisterOperations } from "./singletonRegister.js";

/** The register as it stands once its import has run: a document and the revision a writer pins to. */
interface ImportedSingleton<Document> {
  readonly document: Document;
  readonly revision: number;
}

/** What a pure change decided: the document to write (undefined writes nothing) and the caller's answer. */
export interface SingletonChange<Document, Answer> {
  readonly next: Document | undefined;
  readonly answer: Answer;
}

/**
 * Read a register whose import always answers a document.
 *
 * @param register the register's read and compare-and-set
 * @param errors the domain's factories, for the one shape the import rules out
 * @returns the document and its revision, or the domain's refusal
 */
export async function readImportedSingleton<Document, Failure>({
  home,
  register,
  errors,
}: {
  home: string;
  register: SingletonRegisterOperations<Document, Failure>;
  errors: SingletonRegisterErrorFactories<Failure>;
}): Promise<Result<ImportedSingleton<Document>, Failure>> {
  const read = await register.read({ home });
  if (read.isErr()) {
    return err(read.error);
  }
  const { document, revision } = read.value;
  if (document === undefined || revision === null) {
    return err(
      errors.storeUnavailable({
        doing: "read the register",
        reason: "it answered no row, though its import always supplies one",
      }),
    );
  }
  return ok({ document, revision });
}

/**
 * Change a register by one read and at most one compare-and-set, never retried.
 *
 * @param register the register's read and compare-and-set
 * @param errors the domain's factories, for the one shape the import rules out
 * @param change the pure decision over the document read: what to write, and what to answer
 * @returns the change's answer once written (or when it wrote nothing), or the domain's refusal or conflict
 */
export async function changeImportedSingleton<Document, Failure, Answer>({
  home,
  register,
  errors,
  change,
}: {
  home: string;
  register: SingletonRegisterOperations<Document, Failure>;
  errors: SingletonRegisterErrorFactories<Failure>;
  change: (request: { readonly document: Document }) => SingletonChange<Document, Answer>;
}): Promise<Result<Answer, Failure>> {
  const current = await readImportedSingleton({ errors, home, register });
  if (current.isErr()) {
    return err(current.error);
  }
  const decided = change({ document: current.value.document });
  if (decided.next === undefined) {
    return ok(decided.answer);
  }
  const set = await register.compareAndSet({ document: decided.next, expectedRevision: current.value.revision, home });
  if (set.isErr()) {
    return err(set.error);
  }
  return ok(decided.answer);
}
