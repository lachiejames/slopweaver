/**
 * WHICH standing and managed resync rows this install has retired — the `recipe-retirements` row of
 * `singleton_register`, read through {@link RetirementPort} (`./retirementPort.ts`). The retired
 * `$SLOPWEAVER_HOME/live/recipe/retirements.json` is imported ONCE when no row exists (`./retirementHomeImport.ts`)
 * and never read again.
 *
 * ## Why retirement is a registry, not a deleted definition
 *
 * A standing row is declared by this build (`./standingRows.ts`), so deleting its definition alone is the defect
 * `automation due` exists to shout about: it prints `DECLARED … ABSENT` first and `register-standing` writes it back.
 * Retirement is the owner deciding a declared row does not belong on THIS install — an employer's automations can be
 * turned off on one machine while the same build on another machine may want them. So the decision is install state
 * beside the team repository registry (`./teamRepositoryStore.ts`), never a change to the generic declaration, and
 * `./declaredStandingRows.ts` subtracts it.
 *
 * ## Each entry carries ORIGIN, not authority
 *
 * An entry names an owner-words anchor and the exact words read there (`./retirement.ts` checks them against the
 * record), the same bar a journalled grant meets: a wrong one is visible, and a missing one refuses.
 *
 * ## Absent is valid; unreadable never reads as absent
 *
 * A fresh home has no row and no file, which retires nothing. A document that fails the strict schema or names a
 * recipe twice is a typed error, and so is a store that cannot be reached: a reader that took either as "nothing
 * retired" would let `register-standing` resurrect every retired row, which is the act this registry exists to refuse.
 *
 * ## A write is one compare-and-set
 *
 * A writer replaces the registry at the revision it read; another writer landing first is
 * `RETIREMENTS_REVISION_CONFLICT`, refused and never retried.
 */
import { z } from "zod";

import { errorMessage } from "../../lib/errorMessage.js";
import { err, ok, type Result } from "../../lib/result.js";
import type { RecipeDocumentPort } from "./recipeDocumentPort.js";

/** One retired standing row, and the word that retired it. */
export interface AutomationRetirement {
  readonly recipeId: string;
  /** An owner-words anchor (`talk:`, `call:`, `talk-call:`, `transcript:`). */
  readonly anchor: string;
  /** The owner's exact words, a substring of the record the anchor reads. */
  readonly words: string;
  /** Why this row does not belong on this install, in a sentence a reader can judge. */
  readonly why: string;
  /** When the retirement was recorded. */
  readonly retiredAtIso: string;
}

/** The registry's stored document. */
export interface AutomationRetirementDocument {
  readonly schemaVersion: 1;
  readonly retirements: readonly AutomationRetirement[];
}

/** What a read found — no registry at all, or a valid one (which may itself be empty) — with the revision it is at. */
export type AutomationRetirementRead =
  | { readonly kind: "absent"; readonly retirements: readonly []; readonly revision: undefined }
  | {
      readonly kind: "present";
      readonly retirements: readonly AutomationRetirement[];
      readonly revision: number | undefined;
    };

/** The retired file is there and could not be read. */
export interface RetirementsUnreadableError {
  readonly code: "RETIREMENTS_UNREADABLE";
  readonly message: string;
  readonly path: string;
  readonly cause: unknown;
}

/** The retired file, or the stored row, is not a registry this build accepts. */
export interface RetirementsMalformedError {
  readonly code: "RETIREMENTS_MALFORMED";
  readonly message: string;
  readonly path: string;
  readonly issues: readonly string[];
}

/** The store holding the registry could not be opened or queried; the retired file was not read instead. */
export interface RetirementsStoreUnavailableError {
  readonly code: "RETIREMENTS_STORE_UNAVAILABLE";
  readonly message: string;
  readonly reason: string;
}

/** Another writer replaced the registry first; nothing was written and nothing is retried. */
export interface RetirementsRevisionConflictError {
  readonly code: "RETIREMENTS_REVISION_CONFLICT";
  readonly message: string;
  readonly expectedRevision: number;
}

/** Every way reading or writing the retirement registry can fail. */
export type AutomationRetirementStoreError =
  | RetirementsUnreadableError
  | RetirementsMalformedError
  | RetirementsStoreUnavailableError
  | RetirementsRevisionConflictError;

/** Where a stored row's refusal says it came from, in place of a file path. */
export const RETIREMENTS_STORE_SOURCE = "the store's recipe-retirements row";

/** Build one {@link AutomationRetirementStoreError}. Tests construct fixtures through these. */
export const AutomationRetirementStoreErrors = {
  malformed: ({ path, issues }: { path: string; issues: readonly string[] }): RetirementsMalformedError => ({
    code: "RETIREMENTS_MALFORMED",
    issues,
    message: `the automation retirement registry at ${path} is malformed: ${issues.join("; ")}`,
    path,
  }),
  revisionConflict: ({ expectedRevision }: { expectedRevision: number }): RetirementsRevisionConflictError => ({
    code: "RETIREMENTS_REVISION_CONFLICT",
    expectedRevision,
    message:
      `the automation retirement registry moved under this write (expected revision ${String(expectedRevision)}); ` +
      "nothing was written — run the verb again to re-read it",
  }),
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): RetirementsStoreUnavailableError => ({
    code: "RETIREMENTS_STORE_UNAVAILABLE",
    message:
      `the store could not ${doing} for the automation retirement registry: ${reason} — nothing was read from or ` +
      "written to the retired file; run `slopweaver store status`",
    reason,
  }),
  unreadable: ({ path, cause }: { path: string; cause: unknown }): RetirementsUnreadableError => ({
    cause,
    code: "RETIREMENTS_UNREADABLE",
    message: `cannot read the automation retirement registry at ${path}: ${errorMessage({ error: cause })}`,
    path,
  }),
} as const;

/** The port the registry is read and replaced through (`./retirementPort.ts` builds it). */
export type RetirementPort = RecipeDocumentPort<AutomationRetirementDocument, AutomationRetirementStoreError>;

/** A recipe id as the definition store names its rows: lower-case words joined by single dashes. */
const RECIPE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** A field a reader must be able to go and check: at least one non-whitespace character. */
const filledSchema = z.string().regex(/[^\p{White_Space}]/u, "must carry a non-whitespace character");

const retirementSchema = z.strictObject({
  anchor: filledSchema,
  recipeId: z.string().regex(RECIPE_ID_PATTERN, "a recipe id: lower-case words joined by single dashes"),
  retiredAtIso: z.iso.datetime(),
  why: filledSchema,
  words: filledSchema,
});

const documentSchema = z.strictObject({
  retirements: z.array(retirementSchema),
  schemaVersion: z.literal(1),
});

/**
 * Decode one registry document — the retired file's parsed JSON or a stored row. A recipe retired twice is refused.
 *
 * @param source where the value came from, named in a refusal
 * @param value the parsed JSON
 * @returns the document, or why it is not a registry this build accepts
 */
export function decodeAutomationRetirementDocument({
  source,
  value,
}: {
  source: string;
  value: unknown;
}): Result<AutomationRetirementDocument, AutomationRetirementStoreError> {
  const parsed = documentSchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.map(String).join(".")}: ${issue.message}`);
    return err(AutomationRetirementStoreErrors.malformed({ issues, path: source }));
  }
  const retirements = parsed.data.retirements;
  const repeated = retirements.find(
    (entry, index) => retirements.findIndex((other) => other.recipeId === entry.recipeId) !== index,
  );
  if (repeated !== undefined) {
    return err(
      AutomationRetirementStoreErrors.malformed({ issues: [`${repeated.recipeId} is retired twice`], path: source }),
    );
  }
  return ok({ retirements, schemaVersion: 1 });
}

/**
 * Read the retirement registry under one home.
 *
 * @param home the state home whose store row is read
 * @param retirements the registry's port
 * @returns the registry as read with its revision, or why it could not be
 */
export async function readAutomationRetirements({
  home,
  retirements,
}: {
  readonly home: string;
  readonly retirements: RetirementPort;
}): Promise<Result<AutomationRetirementRead, AutomationRetirementStoreError>> {
  const read = await retirements.read({ home });
  if (read.isErr()) {
    return err(read.error);
  }
  if (read.value.document === undefined) {
    return ok({ kind: "absent", retirements: [], revision: undefined });
  }
  return ok({ kind: "present", retirements: read.value.document.retirements, revision: read.value.revision });
}

/**
 * The recipe ids a registry retires, as a set a filter can ask.
 *
 * @param retirements the registry as read
 * @returns every retired recipe id
 */
export function retiredRecipeIds({
  retirements,
}: {
  readonly retirements: readonly AutomationRetirement[];
}): ReadonlySet<string> {
  return new Set(retirements.map((retirement) => retirement.recipeId));
}

/**
 * Add one retirement to a registry, purely. A recipe already retired keeps its FIRST entry: the word that retired
 * it is the record, and a second retirement changes nothing.
 *
 * @param current the registry as read
 * @param retirement the entry to add
 * @returns the registry sorted by recipe id, and whether the entry was added
 */
export function addAutomationRetirement({
  current,
  retirement,
}: {
  readonly current: readonly AutomationRetirement[];
  readonly retirement: AutomationRetirement;
}): { readonly retirements: readonly AutomationRetirement[]; readonly added: boolean } {
  if (current.some((entry) => entry.recipeId === retirement.recipeId)) {
    return { added: false, retirements: current };
  }
  const retirements = [...current, retirement].toSorted((left, right) => left.recipeId.localeCompare(right.recipeId));
  return { added: true, retirements };
}

/**
 * Remove one recipe's retirement from a registry, purely.
 *
 * @param current the registry as read
 * @param recipeId the recipe to un-retire
 * @returns the registry without it, and the entry removed, or `null` when it was not retired
 */
export function removeAutomationRetirement({
  current,
  recipeId,
}: {
  readonly current: readonly AutomationRetirement[];
  readonly recipeId: string;
}): { readonly retirements: readonly AutomationRetirement[]; readonly removed: AutomationRetirement | null } {
  const removed = current.find((entry) => entry.recipeId === recipeId);
  if (removed === undefined) {
    return { removed: null, retirements: current };
  }
  return { removed, retirements: current.filter((entry) => entry.recipeId !== recipeId) };
}

/**
 * Replace the registry under one home: ONE compare-and-set at the revision the caller read, never retried. Each entry
 * keeps the fixed key order a reader has always seen.
 *
 * @param home the state home whose store row is written
 * @param entries the whole registry
 * @param expectedRevision the revision the caller read; undefined when it read no registry at all
 * @param retirements the registry's port
 * @returns nothing on success, or why the write was refused
 */
export async function writeAutomationRetirements({
  home,
  entries,
  expectedRevision,
  retirements,
}: {
  readonly home: string;
  readonly entries: readonly AutomationRetirement[];
  readonly expectedRevision: number | undefined;
  readonly retirements: RetirementPort;
}): Promise<Result<void, AutomationRetirementStoreError>> {
  const document: AutomationRetirementDocument = {
    retirements: entries.map((entry) => ({
      anchor: entry.anchor,
      recipeId: entry.recipeId,
      retiredAtIso: entry.retiredAtIso,
      why: entry.why,
      words: entry.words,
    })),
    schemaVersion: 1,
  };
  return retirements.replace({ document, expectedRevision, home });
}
