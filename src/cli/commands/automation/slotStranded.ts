/**
 * What a take refuses BEFORE it asks the ledger for its own firing: a row held since the roster was read, and
 * a run stranded on an earlier firing. Both are the row's own standing failure, so neither lets this firing
 * run past it. And the guard its ledger write goes through, which asks the hold and the retirement once more
 * under the lock. The take itself is `./slotRun.ts`.
 */
import type { RecipeDefinition } from "../../../live/automation/definition.js";
import { liftedFailureHoldAskedIso, rowHeldNow, startUnlessHeld } from "../../../live/automation/failureHoldStore.js";
import type { RecipeStorePorts } from "../../../live/automation/ports.js";
import { findStrandedAttempt } from "../../../live/automation/strandedAttempt.js";
import { abandonedDeath, deadLetter, refusedLine } from "./slotDeadLetter.js";
import type { SlotRunDeps, SlotTake } from "./slotRun.js";

/** How a take refused on a hold or retirement placed since its roster was read opens its line. */
const HELD_SINCE_READ = "HELD since the roster was read";

/**
 * Make one ledger write that begins a firing, with the row's hold and retirement asked again UNDER the definition
 * hold lock and the write made before that lock is released — `startUnlessHeld` says why that ordering is the
 * property — as the refusal a take reports when it does not.
 *
 * @param definition the row whose firing the write begins
 * @param home the state home the hold, the retirement and the ledger belong to
 * @param recipe the recipe registers the hold and the retirement are read from
 * @param slotIso the firing being taken, named in a refusal's line
 * @param write the ledger write, made only while the row is neither held nor retired
 * @returns what the write answered, or the take to report in its place
 */
export async function writeUnlessHeld<T>({
  definition,
  home,
  nowIso,
  recipe,
  slotIso,
  write,
}: {
  readonly definition: RecipeDefinition;
  readonly home: string;
  readonly nowIso: string;
  readonly recipe: RecipeStorePorts;
  readonly slotIso: string;
  readonly write: () => Promise<T>;
}): Promise<{ readonly kind: "refused"; readonly take: SlotTake } | { readonly kind: "written"; readonly written: T }> {
  const outcome = await startUnlessHeld({
    definitions: recipe.definitions,
    home,
    nowIso,
    recipeId: definition.recipeId,
    retirements: recipe.retirements,
    start: write,
  });
  if (outcome.kind === "started") {
    return { kind: "written", written: outcome.value };
  }
  const what =
    outcome.kind === "held"
      ? `${HELD_SINCE_READ} — ${outcome.why}`
      : `not taken — ${outcome.why}; the next tick judges it again`;
  return {
    kind: "refused",
    take: {
      died: false,
      failed: false,
      kind: "refused",
      line: refusedLine({ recipeId: definition.recipeId, slotIso, what }),
    },
  };
}

/**
 * Refuse a take of a row a failure held after the roster that chose it was read. Nothing runs and nothing is
 * wrong with the take, so the refusal does not fail.
 *
 * @param definition the row being taken
 * @param home the state home the hold is read under
 * @param recipe the recipe registers the hold and the retirement are read from
 * @param slotIso the firing being taken, named in the line
 * @returns the refusal to report, or `null` when the row is not held
 */
export async function heldSinceRead({
  definition,
  home,
  recipe,
  slotIso,
}: {
  readonly definition: RecipeDefinition;
  readonly home: string;
  readonly recipe: RecipeStorePorts;
  readonly slotIso: string;
}): Promise<SlotTake | null> {
  const heldBecause = await rowHeldNow({
    definitions: recipe.definitions,
    home,
    recipeId: definition.recipeId,
    retirements: recipe.retirements,
  });
  if (heldBecause === null) {
    return null;
  }
  const what = `${HELD_SINCE_READ} — ${heldBecause}`;
  return {
    died: false,
    failed: false,
    kind: "refused",
    line: refusedLine({ recipeId: definition.recipeId, slotIso, what }),
  };
}

/**
 * Hold the row on an earlier firing whose run started and died unjudged, before this firing runs. That
 * death is this row's failure, so it holds the row here rather than the row firing again past it
 * (`live/automation/strandedAttempt.ts`) — unless it was taken before the row's lifted failure hold, which its fix
 * or the owner's `clearedBy` already answered.
 *
 * A definition or a ledger the store will not serve refuses the take rather than reading as "nothing stranded":
 * an unread ledger is no evidence that the earlier firings are settled, and the take that follows would hit the
 * same store anyway. Nothing ran, so the refusal is a failed take the next tick judges again.
 *
 * @param definition the row being taken
 * @param deps the injected edges; `processAlive` judges each earlier holder, `recipe` carries the registers
 * @param holder who is taking the firing, recorded as who observed the death
 * @param home the state home the ledger belongs to
 * @param nowIso the instant the take judges every earlier lease against
 * @param slotIso the firing being taken, which the walk looks back from
 * @returns the dead take to report, or `null` when no earlier firing is stranded
 */
export async function holdStranded({
  definition,
  deps,
  holder,
  home,
  nowIso,
  slotIso,
}: {
  readonly definition: RecipeDefinition;
  readonly deps: SlotRunDeps;
  readonly holder: string;
  readonly home: string;
  readonly nowIso: string;
  readonly slotIso: string;
}): Promise<SlotTake | null> {
  const covered = await liftedFailureHoldAskedIso({
    definitions: deps.recipe.definitions,
    home,
    recipeId: definition.recipeId,
  });
  if (covered.isErr()) {
    return notJudgedTake({ recipeId: definition.recipeId, slotIso, why: covered.error.message });
  }
  const stranded = await findStrandedAttempt({
    cadence: definition.cadence,
    coveredBeforeIso: covered.value,
    home,
    nowIso,
    processAlive: deps.processAlive,
    recipeId: definition.recipeId,
    slotAttempts: deps.recipe.slotAttempts,
    slotIso,
  });
  if (stranded.isErr()) {
    return notJudgedTake({ recipeId: definition.recipeId, slotIso, why: stranded.error.message });
  }
  if (stranded.value === null) {
    return null;
  }
  const death = abandonedDeath({ definition, verdict: stranded.value.verdict });
  if (death === undefined) {
    return null;
  }
  const letter = await deadLetter({
    definition,
    deps,
    detail: death.detail,
    home,
    judged: { attempt: stranded.value.verdict.attempt, holderToken: stranded.value.verdict.holderToken },
    observedBy: holder,
    reason: death.reason,
    slotIso: stranded.value.slotIso,
    what: death.what,
  });
  return { died: letter.died, failed: letter.settlement.failed, kind: "refused", line: letter.settlement.line };
}

/** The take a walk that could not read reports: nothing ran, and the next tick judges the row again. */
function notJudgedTake({ recipeId, slotIso, why }: { recipeId: string; slotIso: string; why: string }): SlotTake {
  return {
    died: false,
    failed: true,
    kind: "refused",
    line: refusedLine({
      recipeId,
      slotIso,
      what: `not taken — the earlier firings could not be judged (${why}); nothing ran, the next tick judges it again`,
    }),
  };
}
