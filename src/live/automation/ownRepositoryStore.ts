/**
 * Every address `automation register-standing` has written into this install's own-repository rows — the
 * `recipe-own-repositories` row of `singleton_register`, read through {@link OwnRepositoryPort}
 * (`./ownRepositoryPort.ts`). The retired `$SLOPWEAVER_HOME/live/recipe/own-repositories.json` is imported ONCE when
 * no row exists (`./ownRepositoryHomeImport.ts`) and never read again.
 *
 * **Why a history.** `./standingRowSupersession.ts` brings a row forward only when it is EXACTLY a shape an earlier
 * build or pass wrote, which is the proof nobody edited it. A repository's address moves, so once a row is derived
 * from `origin` the earlier shape is not in this build. Reading it off the stored row would make every hand edit look
 * like the build's own write; this history holds only slugs a pass resolved and wrote. **Append-only, in order**: a
 * pass that died between this write and its row write, or two moves between passes, still leaves each address
 * recognisable. An append is one compare-and-set at the revision read, so two passes racing cannot drop one
 * another's address: the loser is `OWN_REPOSITORIES_REVISION_CONFLICT`, refused and never retried.
 *
 * **Absent is valid; unreadable never reads as absent.** A fresh home has no row and no file. A document that will not
 * decode, or a store that cannot be reached, is a typed error, because read as empty it would leave a moved row
 * reading as somebody's edit.
 */
import { z } from "zod";

import { errorMessage } from "../../lib/errorMessage.js";
import { err, ok, type Result } from "../../lib/result.js";
import type { RecipeDocumentPort } from "./recipeDocumentPort.js";

/** The history's stored document. */
export interface OwnRepositoryDocument {
  readonly schemaVersion: 1;
  readonly repositories: readonly string[];
}

/** The retired file is there and could not be read. */
interface OwnRepositoriesUnreadableError {
  readonly code: "OWN_REPOSITORIES_UNREADABLE";
  readonly message: string;
  readonly path: string;
  readonly cause: unknown;
}

/** The retired file, or the stored row, is not a history this build accepts. */
interface OwnRepositoriesMalformedError {
  readonly code: "OWN_REPOSITORIES_MALFORMED";
  readonly message: string;
  readonly path: string;
}

/** The store holding the history could not be opened or queried; the retired file was not read instead. */
interface OwnRepositoriesStoreUnavailableError {
  readonly code: "OWN_REPOSITORIES_STORE_UNAVAILABLE";
  readonly message: string;
  readonly reason: string;
}

/** Another writer appended first; nothing was written and nothing is retried. */
interface OwnRepositoriesRevisionConflictError {
  readonly code: "OWN_REPOSITORIES_REVISION_CONFLICT";
  readonly message: string;
  readonly expectedRevision: number;
}

/** Every way reading or extending the history can fail. */
export type OwnRepositoryStoreError =
  | OwnRepositoriesUnreadableError
  | OwnRepositoriesMalformedError
  | OwnRepositoriesStoreUnavailableError
  | OwnRepositoriesRevisionConflictError;

/** Where a stored row's refusal says it came from, in place of a file path. */
export const OWN_REPOSITORIES_STORE_SOURCE = "the store's recipe-own-repositories row";

/** Build one {@link OwnRepositoryStoreError}. */
export const OwnRepositoryStoreErrors = {
  malformed: ({ path, why }: { path: string; why: string }): OwnRepositoriesMalformedError => ({
    code: "OWN_REPOSITORIES_MALFORMED",
    message: `the own-repository history at ${path} is malformed: ${why}`,
    path,
  }),
  revisionConflict: ({ expectedRevision }: { expectedRevision: number }): OwnRepositoriesRevisionConflictError => ({
    code: "OWN_REPOSITORIES_REVISION_CONFLICT",
    expectedRevision,
    message:
      `the own-repository history moved under this write (expected revision ${String(expectedRevision)}); nothing ` +
      "was written — run the verb again to re-read it",
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): OwnRepositoriesStoreUnavailableError => ({
    code: "OWN_REPOSITORIES_STORE_UNAVAILABLE",
    message:
      `the store could not ${doing} for the own-repository history: ${reason} — nothing was read from or written ` +
      "to the retired file; run `slopweaver store status`",
    reason,
  }),
  unreadable: ({ path, cause }: { path: string; cause: unknown }): OwnRepositoriesUnreadableError => ({
    cause,
    code: "OWN_REPOSITORIES_UNREADABLE",
    message: `cannot read the own-repository history at ${path}: ${errorMessage({ error: cause })}`,
    path,
  }),
} as const;

/** The port the history is read and replaced through (`./ownRepositoryPort.ts` builds it). */
export type OwnRepositoryPort = RecipeDocumentPort<OwnRepositoryDocument, OwnRepositoryStoreError>;

const documentSchema = z.strictObject({
  repositories: z.array(z.string().regex(/^[^\s/A-Z]+\/[^\s/A-Z]+$/u, "one lower-case `owner/name` pair")),
  schemaVersion: z.literal(1),
});

/**
 * Decode one history document — the retired file's parsed JSON or a stored row.
 *
 * @param source where the value came from, named in a refusal
 * @param value the parsed JSON
 * @returns the document, or why it is not a history this build accepts
 */
export function decodeOwnRepositoryDocument({
  source,
  value,
}: {
  source: string;
  value: unknown;
}): Result<OwnRepositoryDocument, OwnRepositoryStoreError> {
  const parsed = documentSchema.safeParse(value);
  if (!parsed.success) {
    const why = parsed.error.issues.map((issue) => `${issue.path.map(String).join(".")}: ${issue.message}`).join("; ");
    return err(OwnRepositoryStoreErrors.malformed({ path: source, why }));
  }
  return ok(parsed.data);
}

/**
 * Read the history under one home.
 *
 * @param home the state home whose store row is read
 * @param ownRepositories the history's port
 * @returns every address recorded, oldest first and empty when there is none, or why it could not be read
 */
export async function readOwnRepositories({
  home,
  ownRepositories,
}: {
  readonly home: string;
  readonly ownRepositories: OwnRepositoryPort;
}): Promise<Result<readonly string[], OwnRepositoryStoreError>> {
  const read = await ownRepositories.read({ home });
  if (read.isErr()) {
    return err(read.error);
  }
  if (read.value.document === undefined) {
    return ok([]);
  }
  return ok(read.value.document.repositories);
}

/**
 * Append one address to the history, writing nothing when it is already recorded: one read, one compare-and-set at
 * the revision read, never retried.
 *
 * @param home the state home whose store row is written
 * @param repository the canonical lower-case `owner/name` a pass is about to write into the rows
 * @param ownRepositories the history's port
 * @returns nothing on success, or why the history could not be read or written
 */
export async function recordOwnRepository({
  home,
  repository,
  ownRepositories,
}: {
  readonly home: string;
  readonly repository: string;
  readonly ownRepositories: OwnRepositoryPort;
}): Promise<Result<void, OwnRepositoryStoreError>> {
  const read = await ownRepositories.read({ home });
  if (read.isErr()) {
    return err(read.error);
  }
  const recorded = read.value.document === undefined ? [] : read.value.document.repositories;
  if (recorded.includes(repository)) {
    return ok(undefined);
  }
  return ownRepositories.replace({
    document: { repositories: [...recorded, repository], schemaVersion: 1 },
    expectedRevision: read.value.revision,
    home,
  });
}
