/**
 * What stands at one resync row's path when the writer reaches it, and why a planned write is refused there — the
 * under-the-lock half of `./registrationStore.ts`, which reads the path and the records and acts only on what they
 * allow.
 */
import { readFileSync } from "node:fs";

import { isRecord } from "../../lib/parsers.js";
import { safeJsonParse } from "../../lib/safeJson.js";
import { parseRecipeDefinition, type RecipeDefinition } from "../automation/definition.js";
import type { RegistrationChange } from "./registrationPlan.js";
import { sameDefinition } from "./sameDefinition.js";

/**
 * What physically stands at one row's path, read at the moment of writing.
 *
 * ## Why the writer checks, not only the planner
 *
 * Three separate failures each showed a different way the PLANNER's view of the directory could be
 * wrong while the writer trusted it: a file the parser rejected, a valid file whose embedded recipeId did
 * not match its filename, and a directory that could be written and searched but not LISTED. Each time the
 * create path overwrote the operator's file and recorded this registrar as its owner. Patching the planner
 * per variant is how a fourth gets found, so the writer now reads the one path it is about to touch — by
 * its known name, which works even in a directory that cannot be listed — and acts only on what is there.
 */
export type Occupant =
  | { readonly kind: "absent" }
  | { readonly kind: "row"; readonly recipeId: string; readonly definition: RecipeDefinition }
  | { readonly kind: "unreadable" };

/**
 * The occupant of one path. Any read failure other than "not there" is unreadable, never absent.
 *
 * @param path the row's own path in the definition store
 * @returns what stands there
 */
export function occupantAt({ path }: { readonly path: string }): Occupant {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    // Only a definite ENOENT means nothing is there. A permission or I/O error means SOMETHING may be, and
    // reading that as absent is the exact move that let a create overwrite a file it could not see.
    return isRecord(cause) && cause["code"] === "ENOENT" ? { kind: "absent" } : { kind: "unreadable" };
  }
  let decoded: unknown;
  try {
    decoded = safeJsonParse({ label: `recipe definition ${path}`, text });
  } catch {
    return { kind: "unreadable" };
  }
  const parsed = parseRecipeDefinition({ value: decoded });
  return parsed.isOk()
    ? { definition: parsed.value, kind: "row", recipeId: parsed.value.recipeId }
    : { kind: "unreadable" };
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
 * Why a planned write contradicts what is on disk or in the records read under the lock, or `null` when it may proceed.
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
      : "the plan saw no file here and one stands at this path, so it is not this registrar's to create over";
  }
  if (change.action === "delist" && occupant.kind === "absent") {
    return null;
  }
  if (occupant.kind === "row" && occupant.recipeId === change.recipeId) {
    return null;
  }
  return occupant.kind === "row"
    ? `the file at this path holds recipe \`${occupant.recipeId}\`, not \`${change.recipeId}\` — left as it is`
    : "the file at this path could not be read as a definition, so what it holds is unknown — left as it is";
}
