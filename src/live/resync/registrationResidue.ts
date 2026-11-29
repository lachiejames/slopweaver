/**
 * The verdicts `./registrationPlan.ts` reaches for a managed row NOTHING should write — a target this install retired,
 * a target the build no longer derives, and a file the plan cannot place.
 *
 * Each is a refusal to create or update, so each answers the one question that is left: is there a file this
 * registrar may remove (a delisting), or is what stands there somebody else's work (a conflict)? The answer is always
 * the narrower one when the evidence is incomplete, because retirement and a dropped target are both reasons to stop
 * SCHEDULING a row, never authority to delete bytes this registrar did not write or could not read.
 *
 * Pure: ids and rows in, one change out.
 */
import type { RecipeDefinition } from "../automation/definition.js";
import type { RegistrationChange } from "./registrationPlan.js";

/** The reason a retired target's leftover file is delisted. */
const RETIRED_ON_INSTALL = "retired on this install";

/**
 * What a RETIRED target's id still has standing in the store: nothing, the owned file to delist, or a conflict.
 *
 * A file the parser refused, or a row read from a file not named for it, is the same conflict it is for a wanted
 * target — retirement says the owner wants no row here, never that bytes nobody can read may go.
 *
 * @param recipeId the retired target's id
 * @param current the row the store parsed under that id, if any
 * @param owned the recipe ids a previous pass recorded as its own
 * @param unreadable the file names the store refused
 * @param aliased the recipe ids whose row cannot be tied to one file named for it
 * @returns no change when nothing stands there, else the one change to report
 */
export function retiredResidue({
  recipeId,
  current,
  owned,
  unreadable,
  aliased,
}: {
  readonly recipeId: string;
  readonly current: RecipeDefinition | undefined;
  readonly owned: readonly string[];
  readonly unreadable: readonly string[];
  readonly aliased: readonly string[];
}): readonly RegistrationChange[] {
  const isAliased = aliased.includes(recipeId);
  if (isAliased || unreadable.includes(`${recipeId}.json`)) {
    return [unreadableConflict({ aliased: isAliased, recipeId })];
  }
  if (current === undefined) {
    return [];
  }
  return [delistingFor({ aliased, owned, reason: RETIRED_ON_INSTALL, recipeId })];
}

/**
 * The verdict for a managed-looking row nothing should schedule: its target is gone from the build, or retired here.
 *
 * Delisting is the last of three answers rather than the first: a row whose file cannot be placed, and a row
 * no pass here recorded writing, are somebody's work wearing the prefix. Deleting either would be this
 * registrar tidying a row it never owned, which the planner's header promises it does not do.
 *
 * @param recipeId the row with no wanted policy behind it
 * @param owned the recipe ids a previous pass recorded as its own
 * @param aliased the recipe ids whose row cannot be tied to one file named for it
 * @param reason why nothing should schedule it, carried onto a delisting
 * @returns the change to report for that row
 */
export function delistingFor({
  recipeId,
  owned,
  aliased,
  reason,
}: {
  readonly recipeId: string;
  readonly owned: readonly string[];
  readonly aliased: readonly string[];
  readonly reason: string;
}): RegistrationChange {
  if (aliased.includes(recipeId)) {
    return unreadableConflict({ aliased: true, recipeId });
  }
  if (!owned.includes(recipeId)) {
    return {
      action: "conflict",
      definition: null,
      reason:
        `carries a managed id but no pass on this install recorded writing it, so it is somebody else's ` +
        "row wearing the prefix — left alone rather than delisted",
      recipeId,
    };
  }
  return { action: "delist", definition: null, reason, recipeId };
}

/**
 * The verdict for an id whose file the parser REFUSED.
 *
 * A file that failed to parse is not an absent file, and the difference is somebody's work. Before this,
 * `loadRecipeDefinitions`'s rejected half was dropped on the floor, so a row the parser refused — an
 * unknown kind, a hand edit, a half-written file — read as nothing being there at all, and the create path
 * OVERWROTE it and recorded this registrar as its owner. It is the
 * ownership rule the update and adopt paths already keep, on the one path that had never been asked.
 *
 * An ALIASED id takes the same road for the same reason. When this id's row was read from a file not named
 * for it, or appears in more than one file, the plan cannot know which file it is deciding about. An exact
 * copy in `zz-copy.json` would steer an update over a hand-edited canonical file.
 *
 * @param recipeId the id whose file could not be read, or whose row is not in its own file
 * @param aliased true when the row is aliased rather than unreadable, so the reason names the right cause
 * @returns the conflict to report instead of a create or update
 */
export function unreadableConflict({
  recipeId,
  aliased,
}: {
  readonly recipeId: string;
  readonly aliased: boolean;
}): RegistrationChange {
  const cause = aliased
    ? "this id's row was read from a file not named for it, or from more than one file, so which file the " +
      "plan is deciding about is unknown"
    : "a file stands at this id that the definition parser refused, so what it holds is unknown";
  return {
    action: "conflict",
    definition: null,
    reason: `${cause} — reported rather than written, because a row this registrar cannot place is somebody's work. Resolve it, then run this again`,
    recipeId,
  };
}
