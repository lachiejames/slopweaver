/**
 * When each in-repo definition last ran — the one fact `./definitionDue.ts` needs and nothing else records.
 *
 * Due-ness used to be learned from a schedule outside this repository, so nothing in it had ever needed to
 * remember when a recurring job last fired. The definition store has no such external clock, which is the
 * whole reason a row there could not be scheduled: without a last-run stamp, "has a cadence fired since"
 * has no left-hand side. `automation run-due`, `automation due`, `automation claim` and `automation seat` all read it.
 *
 * It lives in the store: the `recipe-definition-runs` row of `singleton_register`, behind `./definitionRunPort.ts`.
 * The retired `$SLOPWEAVER_HOME/live/recipe/definition-runs.json` is imported ONCE when no row exists
 * (`./definitionRunHomeImport.ts`) and never read again; a store that cannot be reached is a refusal, never that file
 * and never an empty map.
 *
 * ## ONE writer, and the watermark means "finished with"
 *
 * This register is written from exactly one place:
 * `cli/commands/automation/slotRun.ts`'s settle, and only when `./slotAttempt.ts#slotIsRetired` says the firing
 * is finished with. No row runner stamps directly any more. That re-reads `watermarkIso` as what it always
 * meant — the last firing nothing is owed for — and makes it enforced by one writer rather than asserted by
 * a comment. A FAILED firing is deliberately not retired, which is how a retry happens at all.
 *
 * ## One small document, replaced whole, and why that is safe here
 *
 * Bounded by the number of DEFINITIONS, not by anything the data does. That is the distinction `whole-file-json`
 * draws, and it is why this is one document rather than a ledger: a run history would grow with time and belong
 * in a log, while "when did each row last run" is one entry per row forever.
 *
 * ## Replacing it whole means the MERGE is the port's problem, not a caller's
 *
 * A whole-document replace is a read-modify-write, and a read-modify-write split across two callers loses
 * whichever writer read first. {@link recordRecipeDefinitionRun} therefore owns both halves: it re-reads the
 * row under a lock, merges the one entry it was given and compare-and-sets, and it takes no map from its caller
 * at all. A caller's own read is for JUDGING due-ness ({@link readRecipeDefinitionRuns}) and is never an input to
 * a write. What that closed, and what a lost stamp actually costs, is on `./definitionRunPort.ts`.
 */
import { isRecord } from "../../lib/parsers.js";
import { err, ok, type Result } from "../../lib/result.js";
import type { DefinitionRunPort } from "./definitionRunPort.js";
import { type RecipeError, RecipeErrors, recipeErrorLines } from "./errors.js";

/** The schema version new code writes. A reader accepts only this one — nothing older has existed. */
export const RECIPE_DEFINITION_RUNS_SCHEMA_VERSION = 1;

/** What one row's last run left behind. */
export interface RecipeDefinitionRun {
  /** When the run finished — what a reader shows as "last ran". */
  readonly lastRunAtIso: string;
  /**
   * The last cadence SLOT a run covered — what `./definitionDue.ts` judges due-ness against.
   *
   * A different fact from {@link RecipeDefinitionRun.lastRunAtIso} and the reason both are stored: a run for
   * the 12:00 slot that finishes at 13:00:05 has covered 12:00, not 13:00, and judging against its finish
   * instant would silently drop the 13:00 slot.
   */
  readonly watermarkIso: string;
  /** The exit code the verb returned, so a row failing every tick is visible without reading a log. */
  readonly exitCode: number;
  /**
   * When a run of this row FIRST exited 0 — kept across every later run, whatever it exits with.
   *
   * The last run alone cannot answer "has this row ever delivered": a firing the door refused (exit 3) and a
   * firing retired dead after its attempts ran out (exit 1) are both stamped, and a later refusal overwrites an
   * earlier success. A scheduled card's day-one intro (`./firstFiring.ts`) needs exactly that answer. Absent on
   * a record written before the field existed; such a record with exit 0 is read as delivered.
   */
  readonly firstSucceededIso?: string | undefined;
  /**
   * Why the last stamped run did not succeed — its death reason and the failed step's own closing words — so the
   * cause outlives the slot-ledger row it was settled from. Present only on a run retired DEAD; a success
   * arriving later carries none, which clears it, because this field describes the run that finished last.
   */
  readonly failureCause?: string | undefined;
  /**
   * The slot of the dead firing whose cause {@link RecipeDefinitionRun.failureCause} is — the slot ledger holds one
   * row per slot, so this names exactly which row the cause was settled from, and whether the ledger still reads it.
   * Written and cleared with the cause.
   */
  readonly failureSlotIso?: string | undefined;
}

/** Every row's last run, keyed by recipe id. */
export type RecipeDefinitionRuns = Readonly<Record<string, RecipeDefinitionRun>>;

/**
 * One row's last run, or `null` when the row never ran — no stamp is recorded for it, which `judgeRecipeDue`
 * reads as due for the first time.
 *
 * @param runs every row's last run, as read from the runs register
 * @param recipeId the row to look up
 * @returns its last run, or `null` for a row that never ran
 */
export function lastRecipeRun({
  runs,
  recipeId,
}: {
  runs: RecipeDefinitionRuns;
  recipeId: string;
}): RecipeDefinitionRun | null {
  const run = runs[recipeId];
  if (run == null) {
    // Never ran: no stamp recorded for this row.
    return null;
  }
  return run;
}

/**
 * One run entry, or `undefined` when the stored value is not one.
 *
 * An entry with no `watermarkIso` takes its `lastRunAtIso` as the watermark. That is exactly what due-ness
 * was judged against before a slot was recorded, so reading such an entry changes no row's verdict.
 */
function runOf({ value }: { value: unknown }): RecipeDefinitionRun | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { lastRunAtIso, exitCode, watermarkIso, firstSucceededIso, failureCause, failureSlotIso } = value;
  if (typeof lastRunAtIso !== "string" || typeof exitCode !== "number") {
    return undefined;
  }
  const optional = {
    ...(typeof firstSucceededIso === "string" ? { firstSucceededIso } : {}),
    ...(typeof failureCause === "string" ? { failureCause } : {}),
    ...(typeof failureSlotIso === "string" ? { failureSlotIso } : {}),
  };
  if (watermarkIso === undefined) {
    return { exitCode, lastRunAtIso, watermarkIso: lastRunAtIso, ...optional };
  }
  if (typeof watermarkIso !== "string") {
    return undefined;
  }
  return { exitCode, lastRunAtIso, watermarkIso, ...optional };
}

/**
 * The run to store when one arrives for a row that already has one: the new run, with a watermark that never
 * moves BACKWARDS. PURE.
 *
 * A tick takes a firing before it runs it (`./slotLedger.ts`), so two ticks can no longer run one firing at
 * once — but two ticks running DIFFERENT firings of one row can still finish in either order. Without this, the tick covering the OLDER slot finishing second would pull the watermark back and
 * make an already-covered slot due again — a second card, for an alert row. The finish instant and exit code
 * are the newest arrival's, because those describe the run that just happened — unless that arrival FINISHED
 * before the stored run did, when the stored run is still the one that finished last and keeps them. A tie in the
 * same millisecond has no "after", and goes to the run recorded last. `firstSucceededIso` is the
 * stored one when there is one, and otherwise the arrival's own finish instant when it exited 0. `failureCause` and
 * `failureSlotIso` are the arrival's alone, so any later STAMPED run that is not itself a dead firing clears them.
 * A deferral stamps nothing, so it leaves the dead run's instant, exit and cause standing together, as they were.
 *
 * @param stored the row's run already on disk, or `undefined` when it has none
 * @param arriving the run being recorded
 * @returns the run to write
 */
export function mergeRecipeDefinitionRun({
  stored,
  arriving,
}: {
  stored: RecipeDefinitionRun | undefined;
  arriving: RecipeDefinitionRun;
}): RecipeDefinitionRun {
  const succeeded = firstSucceeded({ arriving, stored });
  // An arrival that FINISHED before the stored run (a dead letter stamps the instant it judged, and only after its
  // finding registers) is not the run that finished last, so it never replaces that run's instant, exit or cause.
  const finishedEarlier = stored !== undefined && Date.parse(arriving.lastRunAtIso) < Date.parse(stored.lastRunAtIso);
  const last = finishedEarlier ? stored : arriving;
  const withSuccess = succeeded === undefined ? last : { ...last, firstSucceededIso: succeeded };
  if (stored === undefined || Date.parse(stored.watermarkIso) <= Date.parse(arriving.watermarkIso)) {
    return { ...withSuccess, watermarkIso: arriving.watermarkIso };
  }
  return { ...withSuccess, watermarkIso: stored.watermarkIso };
}

/** The first instant a run of this row exited 0 (known exactly, or an older record's own success), carried forward. */
function firstSucceeded({
  stored,
  arriving,
}: {
  stored: RecipeDefinitionRun | undefined;
  arriving: RecipeDefinitionRun;
}): string | undefined {
  if (stored?.firstSucceededIso !== undefined) {
    return stored.firstSucceededIso;
  }
  // A record written before the field existed, whose own run exited 0, HAS succeeded — carry that forward, or a
  // later failure would erase the only evidence of it.
  if (stored?.exitCode === 0) {
    return stored.lastRunAtIso;
  }
  if (arriving.exitCode === 0) {
    return arriving.lastRunAtIso;
  }
  return undefined;
}

/** The stored document: every row's last run under the one schema version this build writes. */
export interface RecipeDefinitionRunsDocument {
  readonly schemaVersion: typeof RECIPE_DEFINITION_RUNS_SCHEMA_VERSION;
  readonly runs: RecipeDefinitionRuns;
}

/**
 * Decode one stored runs document — the store's row and the retired file alike, so both refuse the same way.
 *
 * Whole or not at all: an entry this build cannot read refuses the document rather than being dropped, because a
 * dropped stamp reads as "never ran" and re-runs the row.
 *
 * @param source where the value came from, named in a refusal — the retired file's path, or the store row
 * @param value the parsed JSON value
 * @returns the document, or why it is not one this build writes
 */
export function decodeRecipeDefinitionRunsDocument({
  source,
  value,
}: {
  source: string;
  value: unknown;
}): Result<RecipeDefinitionRunsDocument, RecipeError> {
  if (!isRecord(value) || value["schemaVersion"] !== RECIPE_DEFINITION_RUNS_SCHEMA_VERSION) {
    return err(RecipeErrors.runsFileWrongSchema({ expected: RECIPE_DEFINITION_RUNS_SCHEMA_VERSION, path: source }));
  }
  const runs = value["runs"];
  if (!isRecord(runs)) {
    return err(RecipeErrors.runsMapMissing({ path: source }));
  }
  const parsed: Record<string, RecipeDefinitionRun> = {};
  for (const [recipeId, entry] of Object.entries(runs)) {
    const run = runOf({ value: entry });
    if (run === undefined) {
      return err(RecipeErrors.runEntryUnreadable({ path: source, recipeId }));
    }
    parsed[recipeId] = run;
  }
  return ok({ runs: parsed, schemaVersion: RECIPE_DEFINITION_RUNS_SCHEMA_VERSION });
}

/**
 * Read every row's last run, through the port, as the printed lines a recipe verb writes on a refusal.
 *
 * No row and no retired file is an empty map, never a failure: an installation that has never run a definition is
 * the ordinary starting state, and every row in it is then due for the first time — which is exactly what
 * `judgeRecipeDue` does with a `null` stamp. A row (or retired file) that will not decode IS a failure, because
 * reading a corrupt stamp as "never ran" would re-run every row on every tick; so is a store outage.
 *
 * @param definitionRuns the runs register's port
 * @param home the state home whose store is read
 * @returns the map, or one line per reason it could not be read
 */
export async function readRecipeDefinitionRuns({
  definitionRuns,
  home,
}: {
  definitionRuns: DefinitionRunPort;
  home: string;
}): Promise<Result<RecipeDefinitionRuns>> {
  // The recipe verbs read this register through a `readonly string[]` contract, so the typed refusal becomes its
  // printed lines at this edge — one per reason, exactly the lines each verb has always written.
  const read = await definitionRuns.read({ home });
  return read.mapErr((error) => recipeErrorLines({ error }));
}

/**
 * Record that one row ran, leaving every other row's stamp alone — the port's locked read, merge and ONE
 * compare-and-set (`./definitionRunPort.ts`), as the printed lines a recipe verb writes on a refusal.
 *
 * @param definitionRuns the runs register's port
 * @param home the state home whose store is written and whose lock serialises the write
 * @param nowIso the instant the lock attempt is judged at
 * @param recipeId the row that ran
 * @param run what the run left behind
 * @returns nothing on success, or one line per reason the stamp did not persist
 */
export async function recordRecipeDefinitionRun({
  definitionRuns,
  home,
  nowIso,
  recipeId,
  run,
}: {
  definitionRuns: DefinitionRunPort;
  home: string;
  nowIso: string;
  recipeId: string;
  run: RecipeDefinitionRun;
}): Promise<Result<null>> {
  const recorded = await definitionRuns.record({ home, nowIso, recipeId, run });
  return recorded.map(() => null).mapErr((error) => recipeErrorLines({ error }));
}
