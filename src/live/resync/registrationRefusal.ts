/**
 * What stands in one resync row when the writer reaches it, and why a planned write is refused there — the
 * under-the-lock half of `./registrationStore.ts`, which reads the row and the records and acts only on what they
 * allow.
 */
import type { RecipeDefinition } from "../automation/definition.js";
import type { StoredRecipeDefinitionRow } from "../automation/definitionPort.js";
import type { RegistrationChange } from "./registrationPlan.js";
import { sameDefinition } from "./sameDefinition.js";

/**
 * What stands in one row's key of the definitions register, read at the moment of writing.
 *
 * ## Why the writer checks, not only the planner
 *
 * Three separate failures each showed a different way the PLANNER's view of the store could be wrong while the
 * writer trusted it: a row the parser rejected, a row under another row's name, and a listing that read empty.
 * Each time the create path overwrote the operator's row and recorded this registrar as its owner. Patching the
 * planner per variant is how a fourth gets found, so the writer reads the one row it is about to touch — by its
 * key, under the lock — and acts only on what is there. Every write it then makes is pinned to the `revision` that
 * read returned, so a row moved since is a refusal rather than an overwrite.
 */
export type Occupant =
  | { readonly kind: "absent" }
  | {
      readonly kind: "row";
      readonly recipeId: string;
      readonly definition: RecipeDefinition;
      readonly revision: number;
    }
  | { readonly kind: "unreadable"; readonly revision: number };

/**
 * The occupant one stored row is: absent, a row this build reads, or one it does not.
 *
 * @param row the row as read under the lock, or `undefined` when the register holds none
 * @returns what stands there
 */
export function occupantOf({ row }: { readonly row: StoredRecipeDefinitionRow | undefined }): Occupant {
  if (row === undefined) {
    return { kind: "absent" };
  }
  if (row.definition.isErr()) {
    return { kind: "unreadable", revision: row.revision };
  }
  return {
    definition: row.definition.value,
    kind: "row",
    recipeId: row.definition.value.recipeId,
    revision: row.revision,
  };
}

/** What the pass read under the lock, every part newer than whatever the plan was decided against. */
export type LockedReads = {
  /** The ids the ownership record names under the lock, so ownership `automation retire` released since is known. */
  readonly ownedNow: ReadonlySet<string>;
  /** The targets the plan withheld as retired, so a delisting it took on a retirement since undone is known. */
  readonly plannedRetired: ReadonlySet<string>;
  /** The ids the registry retires under the lock. */
  readonly retiredNow: ReadonlySet<string>;
};

/**
 * Why a write to a file the locked ownership record does not name is refused, or `null` for an adoption the lock
 * confirms: an earlier build's own write, still reading under the lock exactly as the plan read it.
 */
function unownedRefusal({
  change,
  occupant,
}: {
  readonly change: RegistrationChange;
  readonly occupant: Occupant;
}): string | null {
  if (change.action !== "update" || change.adopts === undefined) {
    return "no longer recorded as this registrar's since this pass was planned, so it was left as it is";
  }
  if (occupant.kind === "row" && sameDefinition({ left: occupant.definition, right: change.adopts })) {
    return null;
  }
  return "changed since the plan read it as an earlier build's own write, so it was left as it is";
}

/** Why a planned write contradicts the retirement or ownership record read under the lock, or `null` when neither does. */
function lockedRefusal({
  change,
  locked,
  occupant,
}: {
  readonly change: RegistrationChange;
  readonly locked: LockedReads;
  readonly occupant: Occupant;
}): string | null {
  const { ownedNow, plannedRetired, retiredNow } = locked;
  const writes = change.action === "create" || change.action === "update";
  if (writes && retiredNow.has(change.recipeId)) {
    return "retired on this install since this pass was planned, so it was not written";
  }
  const unretiredSincePlan = plannedRetired.has(change.recipeId) && !retiredNow.has(change.recipeId);
  if (change.action === "delist" && unretiredSincePlan) {
    return "no longer retired on this install since this pass was planned, so it was left standing";
  }
  const touchesOwnedFile = change.action === "update" || change.action === "delist";
  if (touchesOwnedFile && !ownedNow.has(change.recipeId)) {
    return unownedRefusal({ change, occupant });
  }
  return null;
}

/**
 * Why a planned write contradicts the stored row or the records read under the lock, or `null` when it may proceed.
 *
 * @param change the planned write
 * @param occupant what stands at the row's own path under the lock
 * @param locked the ownership and retirement records read under the lock
 * @returns the reason it is refused, or `null`
 */
export function writeRefusal({
  change,
  occupant,
  locked,
}: {
  readonly change: RegistrationChange;
  readonly occupant: Occupant;
  readonly locked: LockedReads;
}): string | null {
  const fromRecords = lockedRefusal({ change, locked, occupant });
  if (fromRecords !== null) {
    return fromRecords;
  }
  if (change.action === "create") {
    return occupant.kind === "absent"
      ? null
      : "the plan saw no row here and one stands at this key, so it is not this registrar's to create over";
  }
  if (change.action === "delist" && occupant.kind === "absent") {
    return null;
  }
  if (occupant.kind === "row" && occupant.recipeId === change.recipeId) {
    return null;
  }
  return occupant.kind === "row"
    ? `the row at this key holds recipe \`${occupant.recipeId}\`, not \`${change.recipeId}\` — left as it is`
    : "the row at this key could not be read as a definition, so what it holds is unknown — left as it is";
}
