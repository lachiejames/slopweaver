/**
 * Giving back the firing a seat took for a row that is NOT DUE when its seated command runs — the other half of what a
 * claim token buys, beside `./seatedAdmission.ts`'s admission. Split out along the seam the due judgement draws: the
 * admission runs only for a DUE row, and this only for one the tick judged not due, so neither reaches the other.
 */
import type { RecipeDefinition } from "../../../live/automation/definition.js";
import type { RecipeDueVerdict } from "../../../live/automation/definitionDue.js";
import { runShapeForDefinition } from "../../../live/automation/definitionShape.js";
import type { RecipeSlotAttemptPort } from "../../../live/automation/slotAttemptPort.js";
import { giveBackUnstartedAttempt } from "../../../live/automation/slotLedger.js";
import { findAttemptHeldBy } from "../../../live/automation/slotLedgerScan.js";
import type { RowOutcome } from "./rowRunners.js";

/**
 * The outcome of a seated row that ran nothing here with nothing wrong.
 *
 * @param line the line the outcome prints
 * @returns an outcome that ran nothing and failed nothing
 */
export function notRunOutcome({ line, recipeId }: { line: string; recipeId: string }): RowOutcome {
  return { detail: [], exitCode: null, failed: false, line, ran: false, recipeId };
}

/**
 * The outcome of a seated row refused for something wrong.
 *
 * @param line the line naming what was wrong
 * @returns an outcome that ran nothing and carries the FAILED flag
 */
export function failedOutcome({ line, recipeId }: { line: string; recipeId: string }): RowOutcome {
  return { detail: [], exitCode: null, failed: true, line, ran: false, recipeId };
}

/**
 * Give back the firing a seat took for a row that is NOT DUE when its seated command runs, so the attempt
 * does not sit open until its lease runs out.
 *
 * MEASURED (`corpus-resyncs-die-mid-run-before-their-lease-settles`): a seat took the
 * `0 *&#47;4` resyncs' firing for one session, slack ran first for forty minutes, and by then github and
 * linear read DEFERRED to their next-firing successor. The tick passes only DUE rows on, so the token was never read,
 * `run-due` exited 0, and both attempts stayed open with `runStartedAtIso` null until that successor — where
 * `automation status` read them abandoned and `fleet-unhealthy` reported two syncs dying mid-run that never ran.
 *
 * Only a LIVE row's firing is given back — deferred, current or unschedulable. A held or disabled row keeps its
 * attempt unstarted on purpose, so the seat's firing is retaken once the hold lifts. The removal is the same
 * locked check-and-remove `./seatedAdmission.ts`'s carry makes, so a run another invocation started in the gap is
 * left alone.
 *
 * @param claimId the token this process was given by its seat
 * @param definition the spawn-shaped row the tick judged not due
 * @param home the state home the ledger belongs to
 * @param nowIso the reference instant the ledger lock is judged against
 * @param slotAttempts the slot ledger's port
 * @returns the outcome to report, or `null` when this token holds no open attempt on the row
 */
export async function giveBackSeatNotDue({
  claimId,
  definition,
  home,
  nowIso,
  slotAttempts,
}: {
  claimId: string;
  definition: RecipeDefinition;
  home: string;
  nowIso: string;
  slotAttempts: RecipeSlotAttemptPort;
}): Promise<RowOutcome | null> {
  const recipeId = definition.recipeId;
  const found = await findAttemptHeldBy({ holderToken: claimId, home, recipeId, slotAttempts });
  if (found.isErr()) {
    return failedOutcome({ line: `recipe ${recipeId} · REFUSED · ${found.error.message}`, recipeId });
  }
  const held = found.value;
  if (held === null) {
    return null;
  }
  const given = await giveBackUnstartedAttempt({
    holderToken: claimId,
    home,
    nowIso,
    recipeId,
    slotAttempts,
    slotIso: held.slotIso,
  });
  if (given.isErr()) {
    return failedOutcome({ line: `recipe ${recipeId} · REFUSED · ${given.error.message}`, recipeId });
  }
  if (given.value.kind === "started") {
    return notRunOutcome({
      line:
        `recipe ${recipeId} · not due · this token's seated run of firing ${held.slotIso} already started at ` +
        `${given.value.at}, so it is left to settle`,
      recipeId,
    });
  }
  return notRunOutcome({
    line:
      `recipe ${recipeId} · seat given back · its firing ${held.slotIso} never started under this token and the ` +
      "row is not due now, so the attempt is removed rather than left open to its lease; the row's next due " +
      "firing takes it",
    recipeId,
  });
}

/**
 * Give back every seated firing whose LIVE row the tick judged not due — deferred to its successor, already
 * current, or unschedulable — so the seat's attempt is removed now rather than read abandoned at its lease.
 * A held or disabled row is passed over: its attempt stays unstarted so the seat's firing is retaken once the
 * row is back on. With no seat token, or on a dry run, nothing is touched. {@link giveBackSeatNotDue} carries the
 * incident.
 *
 * @param claimId the token this seated process was given, or `null` for an unseated tick
 * @param definitions the rows this tick judged, paired with `verdicts` by position
 * @param dryRun whether this tick only reports, writing nothing
 * @param home the state home the ledger lives under
 * @param nowIso the reference instant
 * @param verdicts one verdict per row, in the same order
 * @returns one outcome per firing given back or left alone
 */
export async function seatGiveBacks({
  claimId,
  definitions,
  dryRun,
  home,
  nowIso,
  slotAttempts,
  verdicts,
}: {
  claimId: string | null;
  definitions: readonly RecipeDefinition[];
  dryRun: boolean;
  home: string;
  nowIso: string;
  slotAttempts: RecipeSlotAttemptPort;
  verdicts: readonly RecipeDueVerdict[];
}): Promise<readonly RowOutcome[]> {
  if (claimId === null || dryRun) {
    return [];
  }
  const outcomes: RowOutcome[] = [];
  for (const [index, definition] of definitions.entries()) {
    const verdict = verdicts[index]!;
    const liveButNotDue = !verdict.due && verdict.offReason === undefined;
    if (!liveButNotDue || runShapeForDefinition({ definition }) !== "spawn") {
      continue;
    }
    const outcome = await giveBackSeatNotDue({ claimId, definition, home, nowIso, slotAttempts });
    if (outcome !== null) {
      outcomes.push(outcome);
    }
  }
  return outcomes;
}
