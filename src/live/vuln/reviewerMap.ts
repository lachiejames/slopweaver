/**
 * WHO the dependency-bump posts ask, as one installation's roster — and which person a GitHub login means.
 *
 * ## Why this is written down and not a derivation
 *
 * The identity map links a person across Slack, Linear and Notion by their trusted email, and GitHub
 * accounts in this organisation carry none — so a GitHub login does not resolve. MEASURED, and reproducible
 * in one command each: `slopweaver identity resolve quinn-acme` refuses ("the only match carries no
 * trusted email"), while `slopweaver identity resolve quinn` resolves. Mangling one into the other is
 * guessing, and it fails on the very next login — `jaspernolan-acme` needs a full name with a space in
 * it that no suffix rule produces. So the association is written down, as `logins`.
 *
 * The roster is written down beside it for a different reason: who reviews these posts by default is the
 * channel's own convention about people, not a fact about the repository. The RULE that reads it lives in
 * code (`../../review/vulnReviewerChoice.ts`); the people it names live here.
 *
 * ## Where it lives
 *
 * It is per-install state naming real people, so it never lives in the repository — `AGENTS.md` § "Porting from
 * private sources", "tools in the codebase, state outside it". Its authority is the store's `vuln-reviewers`
 * row (`./reviewerMapStore.ts`), written by `vulnerability-fix reviewers set --file <path>`; the home file an
 * earlier build read is imported once (`./reviewerMapHomeImport.ts`) and never read again.
 *
 * ## There is no team table
 *
 * A GitHub TEAM never decides who a line asks. MEASURED: collapsing `@acme/acme-eng`
 * onto one member put the same person on 19 of 20 lines across both posts, when the channel's convention
 * names two default reviewers who are both on that team. A team is answered by its MEMBERSHIP, read live,
 * and the rule picks the roster person who is in it. A `teams` key in a document is ignored.
 */
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

/** One installation's reviewer roster, and the person each roster login means. */
export interface VulnReviewerMap {
  /**
   * A GitHub LOGIN (`quinn-acme`), lower-cased, to the identity-map key a `mention` run takes.
   *
   * Keyed without the `@` CODEOWNERS spells, because the `@` is the notation, not the name.
   */
  readonly logins: Readonly<Record<string, string>>;
  /**
   * The logins every line asks by default, in the order a tie between them is broken. Never empty, and
   * every one is a key of {@link logins}.
   */
  readonly defaults: readonly string[];
  /**
   * The logins a line may ask instead, in preference order, when no default can satisfy the code-owner rules
   * GitHub still holds on it. May be empty; every one is a key of {@link logins}.
   */
  readonly fallbacks: readonly string[];
}

/** What a failure about the store row names as its source — never a filesystem path. */
export const VULN_REVIEWERS_STORE_SOURCE = "the store's vuln-reviewers row";

/** A file the roster is read from — the retired home file, or the owner's `--file` — would not be handed over. */
export interface ReviewerMapUnreadableError {
  readonly code: "REVIEWER_MAP_UNREADABLE";
  readonly message: string;
  readonly path: string;
}

/** No row in the store and no retired home file to import: nobody has set a roster on this install. */
export interface ReviewerMapMissingError {
  readonly code: "REVIEWER_MAP_MISSING";
  readonly message: string;
}

/** The row, the retired file or the owner's file was read and is not a reviewer map. */
export interface ReviewerMapInvalidError {
  readonly code: "REVIEWER_MAP_INVALID";
  readonly message: string;
  readonly source: string;
}

/** The store could not be selected, reached or queried. Never answered from the retired file. */
export interface ReviewerMapStoreUnavailableError {
  readonly code: "REVIEWER_MAP_STORE_UNAVAILABLE";
  readonly message: string;
}

/** Another writer replaced the row between this writer's read and its compare-and-set. Never retried. */
export interface ReviewerMapRevisionConflictError {
  readonly code: "REVIEWER_MAP_REVISION_CONFLICT";
  readonly message: string;
  /** The revision this writer pinned to; 0 when it expected no row at all. */
  readonly expectedRevision: number;
}

/** Every way reading or replacing the reviewer map can fail. */
export type VulnReviewerError =
  | ReviewerMapUnreadableError
  | ReviewerMapMissingError
  | ReviewerMapInvalidError
  | ReviewerMapStoreUnavailableError
  | ReviewerMapRevisionConflictError;

/** The verb that writes the roster, named in every refusal that leaves the owner needing one. */
const SET_HINT = "write it with `slopweaver vulnerability-fix reviewers set --file <path>`";

/**
 * Build one {@link VulnReviewerError}. Tests construct fixtures through these, never a hand-built literal.
 *
 * @internal
 */
export const VulnReviewerErrors = {
  invalid: ({ source, why }: { source: string; why: string }): ReviewerMapInvalidError => ({
    code: "REVIEWER_MAP_INVALID",
    message: `the reviewer map in ${source} is not a reviewer map: ${why}`,
    source,
  }),
  missing: (): ReviewerMapMissingError => ({
    code: "REVIEWER_MAP_MISSING",
    message: `no reviewer map is set on this install — ${SET_HINT}`,
  }),
  revisionConflict: ({ expectedRevision }: { expectedRevision: number }): ReviewerMapRevisionConflictError => ({
    code: "REVIEWER_MAP_REVISION_CONFLICT",
    expectedRevision,
    message:
      `another writer replaced the reviewer map first (this write expected revision ${String(expectedRevision)}); ` +
      "read it with `slopweaver vulnerability-fix reviewers show` and set it again if yours should stand",
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): ReviewerMapStoreUnavailableError => ({
    code: "REVIEWER_MAP_STORE_UNAVAILABLE",
    message: `the store could not ${doing} for the reviewer map: ${reason}`,
  }),
  unreadable: ({ path, why }: { path: string; why: string }): ReviewerMapUnreadableError => ({
    code: "REVIEWER_MAP_UNREADABLE",
    message: `cannot read the reviewer map at ${path}: ${why}`,
    path,
  }),
} as const;

/** What a well-formed document holds, said once so every refusal names the same shape. */
const EXPECTED_SHAPE =
  "expected `logins` (GitHub login → identity-map key), `defaults` (a non-empty list of logins) and " +
  "`fallbacks` (a list of logins), every listed login a key of `logins`";

/**
 * Decode one value as a reviewer map, naming where it came from when it is not one.
 *
 * @param source the row or file the value was read from, carried into the refusal
 * @param value the decoded JSON
 * @returns the map, logins lower-cased, or `REVIEWER_MAP_INVALID`
 */
export function decodeVulnReviewerMap({
  source,
  value,
}: {
  source: string;
  value: unknown;
}): Result<VulnReviewerMap, ReviewerMapInvalidError> {
  const shaped = reviewerMapShape({ value });
  if (typeof shaped === "string") {
    return err(VulnReviewerErrors.invalid({ source, why: shaped }));
  }
  return ok(shaped);
}

/**
 * Narrow decoded JSON to the map's shape, or say what is wrong with it.
 *
 * @param value the decoded JSON
 * @returns the map, logins lower-cased, or the one sentence naming what is wrong
 */
export function reviewerMapShape({ value }: { value: unknown }): VulnReviewerMap | string {
  if (!isRecord(value)) {
    return EXPECTED_SHAPE;
  }
  const logins = stringTable({ value: value["logins"] });
  const defaults = loginList({ value: value["defaults"] });
  const fallbacks = loginList({ value: value["fallbacks"] });
  if (logins === undefined || defaults === undefined || fallbacks === undefined || defaults.length === 0) {
    return EXPECTED_SHAPE;
  }
  // An own key, never `logins[login]`: `constructor` would read as mapped off the object's prototype.
  const unmapped = [...defaults, ...fallbacks].filter((login) => !Object.hasOwn(logins, login));
  if (unmapped.length > 0) {
    return `${unmapped.join(", ")} ${unmapped.length === 1 ? "is" : "are"} on the roster but not under \`logins\` — ${EXPECTED_SHAPE}`;
  }
  return { defaults, fallbacks, logins };
}

/** Narrow one field to a flat login-to-person table, logins lower-cased, or `undefined` when a value is not a non-empty string. */
function stringTable({ value }: { value: unknown }): Readonly<Record<string, string>> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const table: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string" || item.length === 0) {
      return undefined;
    }
    table[key.replace(/^@/, "").toLowerCase()] = item;
  }
  return table;
}

/** Narrow one field to a list of logins, lower-cased, or `undefined` when it is not a list of strings. */
function loginList({ value }: { value: unknown }): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const logins: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0) {
      return undefined;
    }
    logins.push(item.replace(/^@/, "").toLowerCase());
  }
  return logins;
}
