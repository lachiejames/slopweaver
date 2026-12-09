/**
 * WHICH team repositories this install declares standing rows for — the `recipe-team-repositories` row of
 * `singleton_register`, read through {@link TeamRepositoryPort} (`./teamRepositoryPort.ts`). The retired
 * `$SLOPWEAVER_HOME/live/recipe/team-repositories.json` is imported ONCE when no row exists
 * (`./teamRepositoryHomeImport.ts`) and never read again.
 *
 * ## Why a registry, rather than inferring the set from the definitions
 *
 * The registry is the declaration of intent. Once a repository is registered, deleting one of its definitions
 * stays loud in `automation due`, because the declaration still names it. Deriving the set from the definitions
 * would recreate the failure `./standingRows.ts` exists to close: deleting a repository's last definition would
 * also delete the evidence that it should exist.
 *
 * ## Why it lives outside the repository
 *
 * Which team repository an install works in is one installation's fact — `AGENTS.md`'s "tools in the codebase,
 * state outside it". Nothing in this tree names one.
 *
 * ## Schema 2 is repository-only; schema 1 still reads
 *
 * Schema 1 also carried an `author` and an optional `renovateAuthor`, which existed only to compile vulnerability-fix
 * top-up rows; those rows are now an installation's own definitions. A schema-1 document is read as a compatibility
 * input and projected to its repositories, its actors validated exactly as before so a broken one is still refused,
 * and the next write lands schema 2.
 *
 * ## Absent is valid; unreadable never reads as absent
 *
 * A fresh home has no row and no file, which declares no team repository. A document that is not the strict schema,
 * names a repository twice or names two repositories with the same name is a typed error, and so is a store that
 * cannot be reached. A reader that took any of those as "none registered" would stop reporting every registered
 * repository's vanished rows, which is the silence this whole mechanism removes.
 *
 * ## A write is one compare-and-set
 *
 * A writer replaces the registry at the revision it read; another writer landing first is
 * `TEAM_REPOSITORIES_REVISION_CONFLICT`, refused and never retried.
 */
import { z } from "zod";

import { errorMessage } from "../../lib/errorMessage.js";
import { err, ok, type Result } from "../../lib/result.js";
import type { RecipeDocumentPort } from "./recipeDocumentPort.js";
import { type TeamRepositoryRegistration, teamRepositoryName } from "./teamStandingRows.js";

/** The registry's stored document, as this build writes it. */
export interface TeamRepositoryDocument {
  readonly schemaVersion: 2;
  readonly repositories: readonly TeamRepositoryRegistration[];
}

/** What a read found — no registry at all, or a valid one (which may itself be empty) — with the revision it is at. */
export type TeamRepositoryRead =
  | { readonly kind: "absent"; readonly repositories: readonly []; readonly revision: undefined }
  | {
      readonly kind: "present";
      readonly repositories: readonly TeamRepositoryRegistration[];
      readonly revision: number | undefined;
    };

/** The retired file is there and could not be read. */
export interface TeamRepositoriesUnreadableError {
  readonly code: "TEAM_REPOSITORIES_UNREADABLE";
  readonly message: string;
  readonly path: string;
  readonly cause: unknown;
}

/** The retired file, or the stored row, is not a registry this build accepts. */
export interface TeamRepositoriesMalformedError {
  readonly code: "TEAM_REPOSITORIES_MALFORMED";
  readonly message: string;
  readonly path: string;
  readonly issues: readonly string[];
}

/** Two repositories share the name every one of their recipe ids is keyed on. */
export interface TeamRepositoryIdCollisionError {
  readonly code: "TEAM_REPOSITORY_ID_COLLISION";
  readonly message: string;
  readonly repositoryName: string;
  readonly repositories: readonly string[];
}

/** The store holding the registry could not be opened or queried; the retired file was not read instead. */
export interface TeamRepositoriesStoreUnavailableError {
  readonly code: "TEAM_REPOSITORIES_STORE_UNAVAILABLE";
  readonly message: string;
  readonly reason: string;
}

/** Another writer replaced the registry first; nothing was written and nothing is retried. */
export interface TeamRepositoriesRevisionConflictError {
  readonly code: "TEAM_REPOSITORIES_REVISION_CONFLICT";
  readonly message: string;
  readonly expectedRevision: number;
}

/** Every way reading, extending or writing the registry can fail. */
export type TeamRepositoryStoreError =
  | TeamRepositoriesUnreadableError
  | TeamRepositoriesMalformedError
  | TeamRepositoryIdCollisionError
  | TeamRepositoriesStoreUnavailableError
  | TeamRepositoriesRevisionConflictError;

/** Where a stored row's refusal says it came from, in place of a file path. */
export const TEAM_REPOSITORIES_STORE_SOURCE = "the store's recipe-team-repositories row";

/** Build one {@link TeamRepositoryStoreError}. Tests construct fixtures through these, never a hand-built literal. */
export const TeamRepositoryStoreErrors = {
  idCollision: ({
    repositoryName,
    repositories,
  }: {
    repositoryName: string;
    repositories: readonly string[];
  }): TeamRepositoryIdCollisionError => ({
    code: "TEAM_REPOSITORY_ID_COLLISION",
    message:
      `${repositories.join(" and ")} share the name \`${repositoryName}\`, which keys every one of their recipe ids — ` +
      "only one of them can be registered",
    repositories,
    repositoryName,
  }),
  malformed: ({ path, issues }: { path: string; issues: readonly string[] }): TeamRepositoriesMalformedError => ({
    code: "TEAM_REPOSITORIES_MALFORMED",
    issues,
    message: `the team repository registry at ${path} is malformed: ${issues.join("; ")}`,
    path,
  }),
  revisionConflict: ({ expectedRevision }: { expectedRevision: number }): TeamRepositoriesRevisionConflictError => ({
    code: "TEAM_REPOSITORIES_REVISION_CONFLICT",
    expectedRevision,
    message:
      `the team repository registry moved under this write (expected revision ${String(expectedRevision)}); nothing ` +
      "was written — run the verb again to re-read it",
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): TeamRepositoriesStoreUnavailableError => ({
    code: "TEAM_REPOSITORIES_STORE_UNAVAILABLE",
    message:
      `the store could not ${doing} for the team repository registry: ${reason} — nothing was read from or written ` +
      "to the retired file; run `slopweaver store status`",
    reason,
  }),
  unreadable: ({ path, cause }: { path: string; cause: unknown }): TeamRepositoriesUnreadableError => ({
    cause,
    code: "TEAM_REPOSITORIES_UNREADABLE",
    message: `cannot read the team repository registry at ${path}: ${errorMessage({ error: cause })}`,
    path,
  }),
} as const;

/** The port the registry is read and replaced through (`./teamRepositoryPort.ts` builds it). */
export type TeamRepositoryPort = RecipeDocumentPort<TeamRepositoryDocument, TeamRepositoryStoreError>;

/** One `owner/name` pair: two non-empty halves, no whitespace, one `/`. */
const REPOSITORY_PATTERN = /^[^\s/]+\/[^\s/]+$/u;

/** A login or app actor: non-empty and whitespace-free — validated on a schema-1 document only. */
const ACTOR_PATTERN = /^\S+$/u;

const repositorySchema = z.string().regex(REPOSITORY_PATTERN, "one `owner/name` pair with no whitespace");

const registrationSchema = z.strictObject({ repository: repositorySchema });

/** Schema 1's registration: the repository plus top-up actors the reader validates and then drops. */
const schemaOneRegistrationSchema = z.strictObject({
  author: z.string().regex(ACTOR_PATTERN, "a non-empty login with no whitespace"),
  renovateAuthor: z.string().regex(ACTOR_PATTERN, "a non-empty login with no whitespace").optional(),
  repository: repositorySchema,
});

const documentSchema = z.discriminatedUnion("schemaVersion", [
  z.strictObject({ repositories: z.array(registrationSchema), schemaVersion: z.literal(2) }),
  z.strictObject({ repositories: z.array(schemaOneRegistrationSchema), schemaVersion: z.literal(1) }),
]);

/** A parsed registration of either schema in canonical form: only the repository, lower-cased. */
function canonical({ parsed }: { parsed: { readonly repository: string } }): TeamRepositoryRegistration {
  return { repository: parsed.repository.toLowerCase() };
}

/**
 * Validate one registration a caller typed, canonicalising its repository — what `register-standing` checks before
 * it touches the store.
 *
 * @param registration the repository as typed
 * @returns the canonical registration, or every reason it was refused
 */
export function parseTeamRepositoryRegistration({
  registration,
}: {
  readonly registration: { readonly repository: string };
}): Result<TeamRepositoryRegistration> {
  const parsed = registrationSchema.safeParse(registration);
  if (!parsed.success) {
    return err(parsed.error.issues.map((issue) => `--repo: ${issue.message}`));
  }
  return ok(canonical({ parsed: parsed.data }));
}

/** The first two registrations that share a repository's name, if any do. */
function nameCollision({
  repositories,
}: {
  repositories: readonly TeamRepositoryRegistration[];
}): TeamRepositoryIdCollisionError | null {
  const byName = new Map<string, string>();
  for (const registration of repositories) {
    const name = teamRepositoryName({ repository: registration.repository });
    const earlier = byName.get(name);
    if (earlier !== undefined) {
      return TeamRepositoryStoreErrors.idCollision({
        repositories: [earlier, registration.repository],
        repositoryName: name,
      });
    }
    byName.set(name, registration.repository);
  }
  return null;
}

/**
 * Decode one registry document — the retired file's parsed JSON or a stored row — into this build's canonical
 * schema-2 document. A schema-1 document projects to its repositories; a repository registered twice and two sharing
 * a name are refused.
 *
 * @param source where the value came from, named in a refusal: the retired file's path, or the store's row
 * @param value the parsed JSON
 * @returns the canonical document, or why it is not a registry this build accepts
 */
export function decodeTeamRepositoryDocument({
  source,
  value,
}: {
  source: string;
  value: unknown;
}): Result<TeamRepositoryDocument, TeamRepositoryStoreError> {
  const parsed = documentSchema.safeParse(value);
  if (!parsed.success) {
    return err(
      TeamRepositoryStoreErrors.malformed({
        issues: parsed.error.issues.map((issue) => `${issue.path.map(String).join(".")}: ${issue.message}`),
        path: source,
      }),
    );
  }
  const repositories = parsed.data.repositories.map((entry) => canonical({ parsed: entry }));
  const repeated = repositories.find(
    (registration, index) => repositories.findIndex((other) => other.repository === registration.repository) !== index,
  );
  if (repeated !== undefined) {
    return err(
      TeamRepositoryStoreErrors.malformed({ issues: [`${repeated.repository} is registered twice`], path: source }),
    );
  }
  const collision = nameCollision({ repositories });
  if (collision !== null) {
    return err(collision);
  }
  return ok({ repositories, schemaVersion: 2 });
}

/**
 * Read the registry under one home.
 *
 * @param home the state home whose store row is read
 * @param teamRepositories the registry's port
 * @returns the registry as read with its revision, or why it could not be
 */
export async function readTeamRepositories({
  home,
  teamRepositories,
}: {
  readonly home: string;
  readonly teamRepositories: TeamRepositoryPort;
}): Promise<Result<TeamRepositoryRead, TeamRepositoryStoreError>> {
  const read = await teamRepositories.read({ home });
  if (read.isErr()) {
    return err(read.error);
  }
  if (read.value.document === undefined) {
    return ok({ kind: "absent", repositories: [], revision: undefined });
  }
  return ok({ kind: "present", repositories: read.value.document.repositories, revision: read.value.revision });
}

/**
 * Add one registration to a registry, purely.
 *
 * A repeat is the list unchanged. A different repository sharing the name is refused because every recipe id would
 * collide.
 *
 * @param current the registry as read
 * @param registration the canonical registration to add
 * @returns the registry sorted by repository, or why the registration was refused
 */
export function addTeamRepository({
  current,
  registration,
}: {
  readonly current: readonly TeamRepositoryRegistration[];
  readonly registration: TeamRepositoryRegistration;
}): Result<readonly TeamRepositoryRegistration[], TeamRepositoryStoreError> {
  if (current.some((entry) => entry.repository === registration.repository)) {
    return ok(current);
  }
  const next = [...current, registration].toSorted((left, right) => left.repository.localeCompare(right.repository));
  const collision = nameCollision({ repositories: next });
  if (collision !== null) {
    return err(collision);
  }
  return ok(next);
}

/**
 * Replace the registry under one home: ONE compare-and-set at the revision the caller read, never retried.
 *
 * @param home the state home whose store row is written
 * @param repositories the whole registry
 * @param expectedRevision the revision the caller read; undefined when it read no registry at all
 * @param teamRepositories the registry's port
 * @returns nothing on success, or why the write was refused
 */
export async function writeTeamRepositories({
  home,
  repositories,
  expectedRevision,
  teamRepositories,
}: {
  readonly home: string;
  readonly repositories: readonly TeamRepositoryRegistration[];
  readonly expectedRevision: number | undefined;
  readonly teamRepositories: TeamRepositoryPort;
}): Promise<Result<void, TeamRepositoryStoreError>> {
  const document: TeamRepositoryDocument = {
    repositories: repositories.map((registration) => ({ repository: registration.repository })),
    schemaVersion: 2,
  };
  return teamRepositories.replace({ document, expectedRevision, home });
}
