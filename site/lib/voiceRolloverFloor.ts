/**
 * The floor a held rollover is judged at, read off the page's own activity on one meter sample: what holds it
 * (`pageRolloverHold`, `./callRolloverFloor.ts`) and, for a context-urgent ask, the one running Codex turn that may be
 * carried to the successor instead of waited on (`carryTurnOf`). Pure, so the meter loop in `useVoiceActivity` only
 * reads and passes it on.
 */
import type { HeldAskStage } from "./callRollover";
import { carryTurnOf, pageRolloverHold, voiceMidAnswerAt } from "./callRolloverFloor";
import type { VoiceActivity } from "./voiceActivity";
import { progressingWork, soleCodexTurnOf } from "./voiceActivityRows";
import { owedFromMs } from "./voiceOwed";
import { ownerOpenAtOf } from "./voiceOwnerTurns";

/**
 * What holds a held rollover's floor this sample, and the turn to carry across when that is the work alone.
 *
 * @param activity the page's folded activity
 * @param inFlight how many in-flight rows the page shows this sample
 * @param nowMs the sample's instant, on `performance.now()`
 * @param stage the held ask's stage, its remainder and whether the context is nearly full
 * @param unwrittenSinceMs when the current call's words were first seen not on disk (`unwrittenSinceAt`)
 * @returns the hold, `undefined` when the floor is free, and the carriable turn, if any
 */
export function rolloverFloorOf({
  activity,
  inFlight,
  nowMs,
  stage,
  unwrittenSinceMs,
}: {
  activity: VoiceActivity;
  inFlight: number;
  nowMs: number;
  stage: HeldAskStage;
  unwrittenSinceMs: number | undefined;
}): { readonly hold: string | undefined; readonly carryTurnId: string | undefined } {
  const floor: Parameters<typeof pageRolloverHold>[0] = {
    answerHandedAtMs: activity.plan.lastAnswerHandedMs,
    answerPendingMs: activity.plan.answerPendingMs,
    completedAtMs: activity.plan.lastCompletedMs,
    heardAtMs: activity.lastHeardMs,
    inFlight,
    nowMs,
    nudgedAtMs: activity.nudgedAtMs,
    owedFromMs: owedFromMs({ activity }),
    ownerAwaitingVoiceMs: activity.owner.awaiting?.sinceMs,
    ownerOpenAtMs: ownerOpenAtOf({ turns: activity.owner }),
    progressingInFlight: progressingWork({ activity, nowMs }),
    remainingMs: stage.remainingMs,
    resumedAtMs: activity.resumedAtMs,
    turn: activity.turn,
    unwrittenSinceMs,
    urgency: stage.urgency,
    voiceMidAnswerMs: voiceMidAnswerAt({ answerOpen: activity.voiceAnswerOpen, lastSpokeMs: activity.lastSpokeMs }),
  };
  const hold = pageRolloverHold(floor);
  // A nearly full thread carries its one running turn to the successor rather than wait out its compaction.
  const carryTurnId = carryTurnOf({
    contextUrgent: stage.contextUrgent,
    hold,
    holdWithoutWork: pageRolloverHold({ ...floor, inFlight: 0, progressingInFlight: 0 }),
    soleTurnId: soleCodexTurnOf({ activity }),
    urgency: stage.urgency,
  });
  return { carryTurnId, hold };
}
