/**
 * What each check of a unit-ledger description review depends on, which decides when an earlier verdict on that check
 * may carry into a fresh review (`./descriptionReviewUnitCarry.ts`). Values only.
 */

/**
 * What an earlier verdict on one check must share with the fresh review before it may carry
 * (`./descriptionReviewUnitCarry.ts`):
 *
 * - `always-fresh`: never carries; the fresh verdict always stands.
 * - `same-rules-unit`: the source was judged under the same rules, and the unit is unchanged — the same id and bytes,
 *   or, from a source that also read the same evidence, the same kind and bytes at any line.
 * - `same-rules-section`: the source was judged under the same rules, and every unit in the unit's check-6 scope is
 *   unchanged: its section, or the whole description for the badges-and-explainer section, the `Checks` section and
 *   an image (`./descriptionReviewUnitSections.ts`).
 * - `same-rules-description`: the source was judged under the same rules, and no unit changed at all.
 * - `same-evidence-unit`: the source read the same evidence, and the unit's kind and bytes are unchanged.
 * - `same-evidence-description`: the source read the same evidence, and no unit changed at all.
 */
export type UnitCarryDependency =
  | "always-fresh"
  | "same-rules-unit"
  | "same-rules-section"
  | "same-rules-description"
  | "same-evidence-unit"
  | "same-evidence-description";

/**
 * What each check of `SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY` (`./descriptionReviewTypes.ts`) depends on, checks 1 to 6
 * in order:
 *
 * 1. claims against the change set, images and live comments: with those and the unit's own bytes unchanged, its
 *    grounding has not moved because a different unit was edited. Measured: a pass re-broke a byte-identical check line
 *    on check 1 over the same evidence and change set because another unit had changed. The stated residue is a
 *    neighbour's edit giving an unchanged word such as "this" a new referent;
 * 2. an act credited to the owner, which reads `evidence/`;
 * 3. an identifying detail: privacy is ALWAYS judged fresh, so a fresh finding on old text is never overridden;
 * 4. the fold, a unit's place;
 * 5. a ruling the unit's own words break, read against the rules alone, so it survives a moved change set or evidence;
 * 6. a ruling about a unit's place or neighbours, which no edit inside its section may have moved. Measured: check 6
 *    once carried only when no unit changed at all, and over one pull request's ten passes two comments untouched
 *    since the first pass failed it in the fourth, because an author fixing a pass always changes some unit.
 */
export const SIX_CHECK_CARRY_DEPENDENCIES: readonly UnitCarryDependency[] = [
  "same-evidence-unit",
  "same-evidence-unit",
  "always-fresh",
  "same-evidence-description",
  "same-rules-unit",
  "same-rules-section",
];
