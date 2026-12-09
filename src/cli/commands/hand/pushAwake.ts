/**
 * What one `hand push` pass decides over (`./push.ts`): the set the owner was last told about, and the open steps that
 * are awake — every waiting step the owner has not snoozed — once the owner's kind-answer presses are recorded.
 *
 * Both stores are read before anything is sent, and either one down is the pass's refusal: the push lane's memory read
 * as empty would re-notify everything the owner was told about, and the snooze store read as empty would push every
 * step the owner put away.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { HandStepError } from "../../../hand/errors.js";
import { handNoteDismissDir } from "../../../hand/note/notePaths.js";
import type { PushedBefore } from "../../../hand/push/select.js";
import { activeSnoozes, snoozePending } from "../../../hand/snoozeStore.js";
import { type HandStep, waitingHandSteps } from "../../../hand/step.js";

import type { HandDeps } from "./deps.js";
import { recordKindPressesAndCheckStores } from "./kindPresses.js";

/**
 * The open steps this lane may push: every waiting step the owner has not snoozed.
 *
 * A notice waits on nobody: its own floating note is the whole of it, never a "waiting on you" banner. A step
 * the owner snoozed is out of the set until its time comes, and then ARRIVES again: the clock is read in the snooze
 * filter, never in the decision, so the lane stays arrival-only. A press a store failure left as a bare marker
 * is a snooze too: the owner made it, and the reconcile already said it could not record it. So is a record
 * that stands but will not read — its wake time is unknown, so the step stays down, named in the diagnostics,
 * exactly as the note's own raise refuses on it (`noteStanding`).
 *
 * @param home the state home whose snooze store is read
 * @param nowIso the instant a snooze is judged at
 * @param steps the open steps the register read
 * @param deps the verb's seams, for the snooze store and the diagnostics a record that will not read writes
 * @returns the steps the lane decides over, or the snooze store's refusal
 */
async function awakeHandSteps({
  home,
  nowIso,
  steps,
  deps,
}: {
  home: string;
  nowIso: string;
  steps: readonly HandStep[];
  deps: HandDeps;
}): Promise<Result<readonly HandStep[], HandStepError>> {
  const snoozes = await deps.snoozes.read({ home });
  if (snoozes.isErr()) {
    return err(snoozes.error);
  }
  snoozes.value.problems.forEach((problem) => {
    deps.writeDiagnostic(`hand push: ${problem.message}`);
  });
  // A marker directory that cannot be named could hold any step's press, so every step stays down, named in the
  // diagnostics, exactly as an unreadable record holds its own step.
  const markerDir = handNoteDismissDir({ home });
  if (markerDir.isErr()) {
    deps.writeDiagnostic(`hand push: ${markerDir.error.message}`);
    return ok([]);
  }
  const snoozed = activeSnoozes({ nowIso, records: snoozes.value.records });
  const unreadable = new Set(snoozes.value.unreadable);
  return ok(
    waitingHandSteps({ steps }).filter(
      (step) =>
        !snoozed.has(step.id) &&
        !unreadable.has(step.id) &&
        !snoozePending({ id: step.id, markerDir: markerDir.value }),
    ),
  );
}

/**
 * The set the owner was last told about, then the owner's kind-answer presses recorded, so a mute or hold stands before
 * anything is raised, then the steps the lane decides over ({@link awakeHandSteps}), and whether a press met a problem
 * — one that may still keep a note down fails the pass.
 *
 * @param home the state home
 * @param nowIso the instant a snooze is judged at
 * @param steps the open steps the register read
 * @param deps the verb's seams: the push lane's memory, the snooze store and the diagnostic channel
 * @returns what the pass decides over, or the first store's refusal — nothing may be sent then
 */
export async function pushPassInputs({
  home,
  nowIso,
  steps,
  deps,
}: {
  home: string;
  nowIso: string;
  steps: readonly HandStep[];
  deps: HandDeps;
}): Promise<Result<{ before: PushedBefore; pressFaulted: boolean; steps: readonly HandStep[] }, HandStepError>> {
  const before = await deps.pushLedger.read({ home });
  if (before.isErr()) {
    return err(before.error);
  }
  const problems = await recordKindPressesAndCheckStores({
    home,
    kindAnswers: deps,
    open: steps,
    verb: "hand push",
    writeDiagnostic: deps.writeDiagnostic,
  });
  const awake = await awakeHandSteps({ deps, home, nowIso, steps });
  return awake.map((decided) => ({ before: before.value, pressFaulted: problems > 0, steps: decided }));
}
