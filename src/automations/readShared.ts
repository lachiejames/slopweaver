/**
 * Every store the Automations page's cards share, each read ONCE for the whole call (`./read.ts` folds them per row).
 *
 * An unreadable store is said into `issues`, never read as empty — the rule `./read.ts`'s header states for the page.
 */
import type { RecipeDefinition } from "../live/automation/definition.js";
import { judgeRecipeDefinitions, type RecipeDueVerdict } from "../live/automation/definitionDue.js";
import { lastRecipeRun, type RecipeDefinitionRuns } from "../live/automation/definitionRunStore.js";
import { type ResyncStateReport, readAllResyncState } from "../live/resync/outcomeStore.js";
import { explanationsOrIssue } from "./cardExplanations.js";
import { type AutomationsReadDeps, readAllAttempts, runsOrIssue } from "./readLedgers.js";
import { notesByActor, type PostingIndex, postingsByFiring, readingsByActor } from "./readOutputs.js";
import { silentAmong } from "./readSilent.js";
import { steersByRecipe } from "./readSteers.js";

/** The firing side of the shared stores: the run stamps, the due verdicts, the slot ledger, postings and silences. */
interface FiringStores {
  readonly attempts: Awaited<ReturnType<typeof readAllAttempts>>["byRecipe"];
  readonly firingsGap: string | null;
  readonly postings: PostingIndex;
  readonly runs: RecipeDefinitionRuns;
  readonly runsGap: string | null;
  readonly silent: Awaited<ReturnType<typeof silentAmong>>;
  readonly verdicts: readonly RecipeDueVerdict[];
}

/** Every store the cards share, as one value. */
export interface SharedStores extends FiringStores {
  readonly explanations: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly notes: Awaited<ReturnType<typeof notesByActor>>;
  readonly readings: ReturnType<typeof readingsByActor>;
  readonly resync: ResyncStateReport;
  readonly steers: ReturnType<typeof steersByRecipe>;
}

/** The firing side, read once: an unreadable run stamps register becomes `runsGap`, never "never ran". */
async function firingStoresOf({
  definitions,
  deps,
  home,
  issues,
  nowIso,
}: {
  definitions: readonly RecipeDefinition[];
  deps: AutomationsReadDeps;
  home: string;
  issues: string[];
  nowIso: string;
}): Promise<FiringStores> {
  const { read: runsRead, runs } = await runsOrIssue({ definitionRuns: deps.recipe.definitionRuns, home, issues });
  const verdicts = judgeRecipeDefinitions({
    definitions,
    nowIso,
    runFor: ({ recipeId }) => lastRecipeRun({ recipeId, runs }),
  });
  const slotAttempts = deps.recipe.slotAttempts;
  const { byRecipe: attempts, gap: firingsGap } = await readAllAttempts({ home, issues, slotAttempts });
  const postings = await postingsByFiring({ home, issues, postings: deps.recipe.postings });
  const silent = await silentAmong({
    attempts,
    definitions,
    home,
    issues,
    nowIso,
    processAlive: deps.processAlive,
    runs,
    runsRead,
    slotAttempts,
  });
  let runsGap: string | null = null;
  if (!runsRead) {
    runsGap = "the run stamps register did not read";
  }
  return { attempts, firingsGap, postings, runs, runsGap, silent, verdicts };
}

/**
 * Read every store the cards share, once for the whole call.
 *
 * @param definitions the roster's runnable rows, in roster order
 * @param deps the stores and liveness probes
 * @param home the Slopweaver home
 * @param issues where an unreadable store is said
 * @param nowIso the instant every reading is made at
 * @returns every shared store's reading
 */
export async function readSharedStores({
  definitions,
  deps,
  home,
  issues,
  nowIso,
}: {
  definitions: readonly RecipeDefinition[];
  deps: AutomationsReadDeps;
  home: string;
  issues: string[];
  nowIso: string;
}): Promise<SharedStores> {
  const firing = await firingStoresOf({ definitions, deps, home, issues, nowIso });
  const resync = await readAllResyncState({ home, resyncState: deps.recipe.resyncState });
  for (const error of resync.corrupt) {
    issues.push(error.message);
  }
  const readings = readingsByActor({ home, issues });
  const notes = await notesByActor({ home, issues, register: deps.register });
  const steers = steersByRecipe({ home, issues });
  const explanations = await explanationsOrIssue({
    failureExplanations: deps.recipe.failureExplanations,
    home,
    issues,
  });
  return { ...firing, explanations, notes, readings, resync, steers };
}
