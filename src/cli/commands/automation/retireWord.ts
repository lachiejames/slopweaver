/**
 * The half of `automation retire` that runs BEFORE the definition hold lock: what a retirement may name, and the
 * owner's word it stands on. Read outside the lock so a slow record read never holds every hold writer up; everything
 * the write depends on is re-read under the lock by `./retire.ts`.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { RawWords } from "../../../handover/hisWordsResolve.js";
import { declaredStandingRows } from "../../../live/automation/declaredStandingRows.js";
import type { RecipeStorePorts } from "../../../live/automation/ports.js";
import { declaredForRetirement, retirementFromWords } from "../../../live/automation/retirement.js";
import type { AutomationRetirement } from "../../../live/automation/retirementStore.js";
import type { RetireOptions } from "./retireArgs.js";

/**
 * The owner's record text, only when it holds every word they said there: a record cut at either end, or one that does
 * not say whether it was, may hold the "no, keep it" beside the words a retirement quotes.
 *
 * @param raw the record as the shared resolver read it
 * @returns the whole text, or why the record cannot stand as the owner's word
 */
export function wholeRecordText({ raw }: { raw: RawWords }): Result<string, string> {
  const cut = raw.headLost || raw.tailLost;
  const unknown = !raw.headKnown || !raw.tailKnown;
  if (cut || unknown) {
    const why = cut ? "holds only part of what the owner said there" : "predates saying whether the words were cut";
    return err(`the record ${why} — name the call's own stretch instead`);
  }
  return ok(raw.text);
}

/**
 * Every standing row the home declares, retired ones included, and every managed resync id the roster derives — what a
 * retirement may name.
 *
 * @param managedResyncIds every managed resync id this build's roster derives for the home
 * @param recipe the recipe registers the declaration reads
 * @returns every retirable recipe id, or why the declaration did not read
 */
export async function retirableUniverse({
  home,
  managedResyncIds,
  recipe,
}: {
  readonly home: string;
  readonly managedResyncIds: readonly string[];
  readonly recipe: RecipeStorePorts;
}): Promise<Result<readonly string[], string>> {
  return (await declaredStandingRows({ home, recipe }))
    .map((declared) => [...new Set([...declared.universe.map((row) => row.definition.recipeId), ...managedResyncIds])])
    .mapErr((error) => error.message);
}

/**
 * The owner's retirement entry, checked against the declaration and composed off the owner's record.
 *
 * @param declaredIds every recipe id a retirement may name
 * @param deps the clock and the owner's record reader
 * @param options the resolved retirement invocation
 * @returns the entry to record, or why it cannot be composed
 */
export function composeRetirement({
  declaredIds,
  deps,
  options,
}: {
  readonly declaredIds: readonly string[];
  readonly deps: {
    readonly now: () => string;
    readonly readRecord: (options: { readonly anchor: string; readonly home: string }) => Result<string, string>;
  };
  readonly options: Extract<RetireOptions, { kind: "retire" }>;
}): Result<AutomationRetirement, string> {
  const declared = declaredForRetirement({ recipeId: options.recipeId, retirableIds: declaredIds });
  if (declared.isErr()) {
    return err(declared.error.message);
  }
  const record = deps.readRecord({ anchor: options.anchor, home: options.home });
  if (record.isErr()) {
    return err(`their record at ${options.anchor} did not read: ${record.error}`);
  }
  return retirementFromWords({
    anchor: options.anchor,
    recipeId: options.recipeId,
    recordText: record.value,
    retiredAtIso: deps.now(),
    why: options.why,
    words: options.words,
  }).mapErr((error) => error.message);
}
