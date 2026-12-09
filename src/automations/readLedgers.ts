/**
 * The ledgers the Automations page reads, each listed or read ONCE per status read: the slot ledger, the run stamps,
 * and the sync-run ledger, every one a store register behind its port. The effectful half `./read.ts` joins into cards.
 *
 * **An unreadable store is said, never read as empty.** Each reader here returns what it read AND, when it could not
 * read all of it, the reason — pushed onto the report's `issues` and carried to every card that would otherwise
 * read the absence as "nothing happened".
 */
import { liveRefreshes } from "../corpus/refreshSlot.js";
import type { HandRegisterPort } from "../hand/registerPort.js";
import { BRONZE_SOURCES } from "../integrations/corpusSources.js";
import { isOneOf } from "../lib/parsers.js";
import type { DefinitionRunPort } from "../live/automation/definitionRunPort.js";
import { type RecipeDefinitionRuns, readRecipeDefinitionRuns } from "../live/automation/definitionRunStore.js";
import type { ProcessAlive } from "../live/automation/holderLiveness.js";
import type { RecipeStorePorts } from "../live/automation/ports.js";
import type { RecipeSlotAttempt } from "../live/automation/slotAttempt.js";
import type { RecipeSlotAttemptPort } from "../live/automation/slotAttemptPort.js";
import { foldSyncRun, type SyncRunView } from "../syncRun/fold.js";
import { readRecentSyncRuns, type SyncRunPort } from "../syncRun/store.js";

/** How many of a source's newest sync runs the page carries. */
const SYNC_RUNS_SHOWN = 5;

/** The edges a read needs from the machine. */
export interface AutomationsReadDeps {
  /** The hand-step register's door, read for the floating notes each row's firings put up. */
  readonly register: HandRegisterPort;
  /** Whether a slot holder's pid runs — `recipeHolderAlive` in production. */
  readonly processAlive: ProcessAlive;
  /** Whether the run that started at `startedAtIso` as `pid` still holds `source`'s refresh slot. */
  readonly holdsSlot: (args: { pid: number; source: string; startedAtIso: string }) => boolean;
  /** Every recipe register in the store — `recipeStorePorts()` in production. */
  readonly recipe: RecipeStorePorts;
  /** The sync-run ledger — `syncRunPort()` in production. */
  readonly syncRuns: SyncRunPort;
}

/**
 * Whether one of a source's live slot holders is the run that wrote a ledger: the same pid, holding a slot taken
 * no later than the run started. Refresh takes the slot before it writes its `started` row, so a holder whose slot
 * is NEWER than the run is a recycled pid refreshing the same source, and the old run is dead.
 *
 * @param holders the source's live slot holders
 * @param pid the pid the run's `started` row names
 * @param startedAtIso when the run wrote its `started` row
 * @returns whether that run still holds the slot
 */
export function slotHeldByRun({
  holders,
  pid,
  startedAtIso,
}: {
  holders: readonly { readonly pid: number; readonly startedAtIso: string }[];
  pid: number;
  startedAtIso: string;
}): boolean {
  const runStart = Date.parse(startedAtIso);
  return holders.some((holder) => holder.pid === pid && Date.parse(holder.startedAtIso) <= runStart);
}

/**
 * The production slot probe: the machine-wide refresh slot, read without taking it.
 *
 * @returns the probe
 */
export function productionHoldsSlot(): AutomationsReadDeps["holdsSlot"] {
  return ({ pid, source, startedAtIso }) => {
    if (!isOneOf(source, BRONZE_SOURCES)) {
      return false;
    }
    return slotHeldByRun({ holders: liveRefreshes({ sources: [source] }), pid, startedAtIso });
  };
}

/**
 * Whether a decoded row is one the scheduler could have written, so every verb keyed by it finds the same row. Its
 * slot is a canonical ISO instant — `--help` there would turn the printed `automation explain` into its usage — and
 * its attempt a whole number from 1, which prints as the digits `automation explain --attempt` accepts. (That it sits
 * under its own recipe and slot's key the register's decoder already refuses otherwise.) Anything else is a gap, not
 * a firing.
 */
function asTheSchedulerWrites({ attempt }: { attempt: RecipeSlotAttempt }): boolean {
  const at = Date.parse(attempt.slotIso);
  return (
    Number.isSafeInteger(attempt.attempt) &&
    attempt.attempt >= 1 &&
    !Number.isNaN(at) &&
    new Date(at).toISOString() === attempt.slotIso
  );
}

/**
 * Every firing row in the ledger, grouped by recipe — one paged scan of the slot-attempt register — and, when the
 * store would not answer or a row in it would not decode, the gap every card must say rather than read as empty.
 *
 * @param slotAttempts the slot ledger's port
 * @param home the state home
 * @param issues where the gap is said
 * @returns the firings by recipe id, and the gap or `null`
 */
export async function readAllAttempts({
  slotAttempts,
  home,
  issues,
}: {
  slotAttempts: RecipeSlotAttemptPort;
  home: string;
  issues: string[];
}): Promise<{
  byRecipe: Map<string, RecipeSlotAttempt[]>;
  gap: string | null;
}> {
  const byRecipe = new Map<string, RecipeSlotAttempt[]>();
  const scanned = await slotAttempts.scan({ home });
  if (scanned.isErr()) {
    const gap = `the slot ledger would not read (${scanned.error.message}), so no firing history can be read`;
    issues.push(gap);
    return { byRecipe, gap };
  }
  let corrupt = 0;
  for (const row of scanned.value) {
    if (row.attempt.isErr() || !asTheSchedulerWrites({ attempt: row.attempt.value })) {
      corrupt += 1;
      continue;
    }
    const attempt = row.attempt.value;
    const list = byRecipe.get(attempt.recipeId);
    if (list === undefined) {
      byRecipe.set(attempt.recipeId, [attempt]);
    } else {
      list.push(attempt);
    }
  }
  if (corrupt === 0) {
    return { byRecipe, gap: null };
  }
  const gap = `${String(corrupt)} slot ledger row(s) did not decode, so the firings they record are missing from every card`;
  issues.push(gap);
  return { byRecipe, gap };
}

/**
 * The newest runs of one source, folded, and why they would not read — said as an issue AND carried to the card.
 *
 * @param home the state home
 * @param source the corpus source
 * @param nowIso the instant elapsed and quiet time are measured to
 * @param deps the slot probe and the sync-run ledger
 * @param issues where an unreadable ledger is said
 * @returns the runs, newest first, and the gap or `null`
 */
export async function syncRunsOf({
  home,
  source,
  nowIso,
  deps,
  issues,
}: {
  home: string;
  source: string;
  nowIso: string;
  deps: AutomationsReadDeps;
  issues: string[];
}): Promise<{ runs: SyncRunView[]; gap: string | null }> {
  const stored = await readRecentSyncRuns({ home, limit: SYNC_RUNS_SHOWN, source, syncRuns: deps.syncRuns });
  if (stored.isErr()) {
    issues.push(stored.error.message);
    return { gap: stored.error.message, runs: [] };
  }
  const runs = stored.value.map((run) =>
    foldSyncRun({
      events: run.events,
      holdsSlot: deps.holdsSlot,
      malformedLines: run.malformedLines,
      nowIso,
      runId: run.runId,
      source: run.source,
    }),
  );
  return { gap: null, runs };
}

/**
 * The sources that have at least one sync run in the ledger, whatever their scheduling. A store that will not answer
 * is said, because an empty list would hide every hand-run sync.
 *
 * @param syncRuns the sync-run ledger
 * @param home the state home
 * @param issues where an unlistable ledger is said
 * @returns the source names, sorted
 */
export async function ledgerSources({
  syncRuns,
  home,
  issues,
}: {
  syncRuns: SyncRunPort;
  home: string;
  issues: string[];
}): Promise<readonly string[]> {
  const sources = await syncRuns.sources({ home });
  if (sources.isErr()) {
    issues.push(
      `the sync-run ledger will not list (${sources.error.message}), so no sync a scheduled row does not cover is shown`,
    );
    return [];
  }
  return sources.value;
}

/**
 * The stored run stamps, or `null` with the reason said — every row then reads as never run and none as stopped.
 *
 * @param definitionRuns the runs register's port
 * @param home the state home
 * @param issues where an unreadable store is said
 * @returns the run stamps and whether they read — none when they would not, so every row then reads as never run
 */
export async function runsOrIssue({
  definitionRuns,
  home,
  issues,
}: {
  definitionRuns: DefinitionRunPort;
  home: string;
  issues: string[];
}): Promise<{
  read: boolean;
  runs: RecipeDefinitionRuns;
}> {
  const runs = await readRecipeDefinitionRuns({ definitionRuns, home });
  if (runs.isErr()) {
    for (const line of runs.error) {
      issues.push(`${line} — every row reads as never run, and none can be read as stopped`);
    }
    return { read: false, runs: {} };
  }
  return { read: true, runs: runs.value };
}
