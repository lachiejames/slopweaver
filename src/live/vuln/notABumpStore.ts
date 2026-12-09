/**
 * WHICH packages a vulnerability-fix top-up never batches, because no bump can fix them — one installation's
 * record, each ruling carrying the anchor it came from.
 *
 * ## Why it exists
 *
 * MEASURED: the security top-up for `acme/acme-admin` ranked worst CVSS first and handed its seat
 * `@fastify/reply-from`, which only a fastify 5 migration clears. The owner's standing ruling was to skip the fastify
 * ones and fill the batch, and the fleet had skipped them by hand several times, but that ruling
 * lived only as a prose knowledge row the planner never read — so the seat parked the whole batch asking the owner
 * again, and the post missed the owner's deliver-by. A ruling the planner reads is the fix; a seat that judges a new hard
 * bump records it here with `vulnerability-fix not-a-bump record`, so the next generation does not plan it again.
 *
 * ## Where it lives
 *
 * Which packages of which repository are stuck behind a migration is one installation's fact, so it never lives in
 * the repository — `AGENTS.md`'s "tools in the codebase, state outside it". Its authority is the store's
 * `vuln-not-a-bump` row of `singleton_register`, a whole `{ entries }` document, behind the port in
 * `./notABumpPort.ts`. This module is the domain alone — the ruling, its decoder, the upsert, the match and the
 * errors — so the port and the one-time import (`./notABumpHomeImport.ts`) both build on it.
 *
 * ## The two spellings a ruling may use
 *
 * An exact package name, or a whole npm scope as `@scope/*` — "the fastify ones" are `fastify` and every
 * `@fastify/` package. No other wildcard is read: a pattern language is a second place a ruling could quietly
 * cover more than it was meant to.
 */
import { z } from "zod";

import { err, ok, type Result } from "#lib/result.js";

/** One package ruled not fixable by a bump in one repository, and where that ruling came from. */
export interface NotABumpRuling {
  /** `owner/name` — a ruling never reaches past the repository it was made about. */
  readonly repo: string;
  /** An exact package name, or `@scope/*` for every package in one npm scope. */
  readonly package: string;
  /** Why no bump fixes it — what a reader needs to know whether the ruling still holds. */
  readonly why: string;
  /** Where the ruling came from: a knowledge row, a transcript turn, a Queue card. */
  readonly anchor: string;
  readonly recordedIso: string;
}

/** The whole document the row holds, and the retired file held before it. */
export interface NotABumpDocument {
  readonly entries: readonly NotABumpRuling[];
}

/** What a failure about the store row names as its source — never a filesystem path. */
export const VULN_NOT_A_BUMP_STORE_SOURCE = "the store's vuln-not-a-bump row";

/** The row or the retired file could not be read, or is not a ruling document. Absence is not this: it is no rulings. */
export interface NotABumpUnreadableError {
  readonly code: "NOT_A_BUMP_UNREADABLE";
  readonly message: string;
  /** The retired file's path, or {@link VULN_NOT_A_BUMP_STORE_SOURCE}. */
  readonly source: string;
}

/** A ruling could not be written: it is not a ruling, or another recorder holds the lock. */
export interface NotABumpWriteFailedError {
  readonly code: "NOT_A_BUMP_WRITE_FAILED";
  readonly message: string;
}

/** The store could not be selected, reached or queried. Never answered from the retired file. */
export interface NotABumpStoreUnavailableError {
  readonly code: "NOT_A_BUMP_STORE_UNAVAILABLE";
  readonly message: string;
}

/** Another writer replaced the row between this recorder's read and its compare-and-set. Never retried. */
export interface NotABumpRevisionConflictError {
  readonly code: "NOT_A_BUMP_REVISION_CONFLICT";
  readonly message: string;
  /** The revision this writer pinned to; 0 when it expected no row at all. */
  readonly expectedRevision: number;
}

/** Every way reading or recording a ruling can fail. */
export type NotABumpError =
  NotABumpUnreadableError | NotABumpWriteFailedError | NotABumpStoreUnavailableError | NotABumpRevisionConflictError;

/**
 * Build one {@link NotABumpError}. Tests construct fixtures through these, never a hand-built literal.
 *
 * @internal
 */
export const NotABumpErrors = {
  revisionConflict: ({ expectedRevision }: { expectedRevision: number }): NotABumpRevisionConflictError => ({
    code: "NOT_A_BUMP_REVISION_CONFLICT",
    expectedRevision,
    message:
      `another recorder wrote the not-a-bump rulings first (this write expected revision ${String(expectedRevision)}); ` +
      "nothing was recorded — record the ruling again over what now stands",
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): NotABumpStoreUnavailableError => ({
    code: "NOT_A_BUMP_STORE_UNAVAILABLE",
    message: `the store could not ${doing} for the not-a-bump rulings: ${reason}`,
  }),
  unreadable: ({ source, why }: { source: string; why: string }): NotABumpUnreadableError => ({
    code: "NOT_A_BUMP_UNREADABLE",
    message: `cannot read the not-a-bump rulings in ${source}: ${why}`,
    source,
  }),
  writeFailed: ({ why }: { why: string }): NotABumpWriteFailedError => ({
    code: "NOT_A_BUMP_WRITE_FAILED",
    message: `cannot record the not-a-bump ruling: ${why}`,
  }),
} as const;

/** `owner/name`, each half GitHub's own character set. */
const REPO_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

/** A whole npm scope: `@scope/*`, and nothing else carrying a `*`. */
const SCOPE_GLOB = /^@[^/*\s]+\/\*$/;

/**
 * Whether a ruling's package spelling is one this store reads: an exact name with no `*` or whitespace, or a whole scope.
 *
 * @param spelling the `package` field as written
 * @returns true for an exact name or `@scope/*`
 */
export function isNotABumpPackageSpelling({ spelling }: { spelling: string }): boolean {
  return SCOPE_GLOB.test(spelling) || /^[^*\s]+$/.test(spelling);
}

const rulingSchema = z.strictObject({
  anchor: z.string().trim().min(1),
  package: z.string().refine((spelling) => isNotABumpPackageSpelling({ spelling }), {
    message: "an exact package name or `@scope/*`, nothing else",
  }),
  recordedIso: z.iso.datetime({ offset: true }),
  repo: z.string().regex(REPO_PATTERN, "an `owner/name` pair"),
  why: z.string().trim().min(1),
});

const documentSchema = z
  .strictObject({ entries: z.array(rulingSchema) })
  .refine(
    (document) =>
      new Set(document.entries.map((entry) => rulingKey({ ruling: entry }))).size === document.entries.length,
    { message: "a (repo, package) pair is ruled twice" },
  );

/** The one identity a ruling has: its repository and its package spelling. */
function rulingKey({ ruling }: { ruling: Pick<NotABumpRuling, "package" | "repo"> }): string {
  return `${ruling.repo} ${ruling.package}`;
}

/**
 * Decode one value as a ruling document — strict, with a `(repo, package)` pair ruled twice refused.
 *
 * @param source the row or file the value was read from, carried into the refusal
 * @param value the decoded JSON
 * @returns the document, or `NOT_A_BUMP_UNREADABLE` naming what is wrong
 */
export function decodeNotABumpDocument({
  source,
  value,
}: {
  source: string;
  value: unknown;
}): Result<NotABumpDocument, NotABumpUnreadableError> {
  const parsed = documentSchema.safeParse(value);
  if (!parsed.success) {
    return err(NotABumpErrors.unreadable({ source, why: z.prettifyError(parsed.error) }));
  }
  return ok(parsed.data);
}

/**
 * Check one ruling a recorder is about to write against the same strict shape a read decodes.
 *
 * @param ruling the ruling as the caller built it
 * @returns the ruling, or `NOT_A_BUMP_WRITE_FAILED` naming what is wrong with it
 */
export function checkNotABumpRuling({
  ruling,
}: {
  ruling: NotABumpRuling;
}): Result<NotABumpRuling, NotABumpWriteFailedError> {
  const checked = rulingSchema.safeParse(ruling);
  if (!checked.success) {
    return err(NotABumpErrors.writeFailed({ why: z.prettifyError(checked.error) }));
  }
  return ok(checked.data);
}

/**
 * Upsert one ruling by `(repo, package)`: the newer word about the same package replaces the older, at the end.
 *
 * @param entries every ruling the register holds now
 * @param ruling the ruling being recorded
 * @returns the rulings after the upsert
 */
export function upsertNotABumpRuling({
  entries,
  ruling,
}: {
  entries: readonly NotABumpRuling[];
  ruling: NotABumpRuling;
}): readonly NotABumpRuling[] {
  const key = rulingKey({ ruling });
  return [...entries.filter((entry) => rulingKey({ ruling: entry }) !== key), ruling];
}

/**
 * Whether a package is ruled not a bump in a repository.
 *
 * An exact ruling matches only the whole name, so `fastify` never covers `fastify-plugin`; a scope ruling matches
 * only names inside that scope, so `@fastify/*` covers `@fastify/reply-from` and neither `@fastify` nor
 * `@fastifyx/core`.
 *
 * @param packageName the package as the Dependabot alert names it
 * @param repo `owner/name` the alert is in
 * @param rulings every ruling the store holds
 * @returns true when a ruling for this repository covers the package
 */
export function packageIsNotABump({
  packageName,
  repo,
  rulings,
}: {
  packageName: string;
  repo: string;
  rulings: readonly NotABumpRuling[];
}): boolean {
  return rulings.some((ruling) => {
    if (ruling.repo !== repo) {
      return false;
    }
    if (SCOPE_GLOB.test(ruling.package)) {
      return packageName.startsWith(ruling.package.slice(0, -1));
    }
    return ruling.package === packageName;
  });
}
