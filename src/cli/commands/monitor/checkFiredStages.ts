/**
 * A FIRED `monitor check` pass's after-stages: each lost notice's note raised again, every "When it gets worse" hold
 * judged, and the fleet-health note's memory moved. A rehearsal runs none of them (`./check.ts`).
 */
import { macosOnly } from "../../../hand/note/raise.js";
import type { HandRegisterPort } from "../../../hand/registerPort.js";
import type { HandHoldPorts } from "../../../hand/statePorts.js";
import type { HandStep } from "../../../hand/step.js";
import { runFiredEscalations } from "../../../monitor/escalationStage.js";
import { recordFleetHealthShown } from "../../../monitor/fleetHealthShown.js";
import type { FleetHealthShownPort } from "../../../monitor/fleetHealthShownStore.js";
import { monitorNoteStanding } from "../../../monitor/kindAnswerGate.js";
import { noticesToReraise, reraiseLostNotices } from "../../../monitor/noticeReraise.js";
import type { NoteRaiser, PassOutcome } from "../../../monitor/pass.js";
import type { PassAction } from "../../../monitor/passSettle.js";
import type { KindAnswerPorts } from "../../../monitor/statePorts.js";

/**
 * A fired pass's after-stages, appended to its rows.
 *
 * @param now the hand clock — every record the pass writes, a hold's baseline instant included, is stamped by it
 * @param platform the platform the note would draw on
 * @param passed the fired pass
 * @param open the open steps read before it
 * @param raiseNote the gated raiser every automatic raise goes through
 * @param rawRaiser the ungated raiser, for the escalation stage alone
 * @param register the hand register's door
 * @param stillHeld whether this pass still holds the fired-pass lease — an overtaken one judges no hold
 * @param holds the Later and snooze stores a lost notice's standing asks, and the owner's mutes and holds until worse
 * @param fleetHealthShown the fleet-health note's memory, moved once the pass posted or read the fleet clear
 * @returns the pass with the after-stages' rows appended, and whether the escalation stage met a failure
 */
export async function withFiredStages({
  fleetHealthShown,
  holds,
  home,
  now,
  open,
  passed,
  platform,
  raiseNote,
  rawRaiser,
  register,
  stillHeld,
  writeDiagnostic,
}: {
  fleetHealthShown: FleetHealthShownPort;
  holds: HandHoldPorts & KindAnswerPorts;
  home: string;
  now: () => string;
  open: readonly HandStep[];
  passed: PassOutcome;
  platform: string;
  raiseNote: NoteRaiser;
  rawRaiser: NoteRaiser;
  register: HandRegisterPort;
  stillHeld: () => boolean;
  writeDiagnostic: (line: string) => void;
}): Promise<{ outcome: PassOutcome; stageFaulted: boolean }> {
  const reraised = await reraisedNotices({ holds, home, now, open, passed, platform, raiseNote });
  const escalated = await runFiredEscalations({
    home,
    kindAnswers: holds,
    nowIso: now(),
    raiseNote: rawRaiser,
    readings: passed.readings,
    register,
    stillHeld,
    writeDiagnostic,
  });
  return {
    outcome: {
      ...passed,
      actions: [
        ...passed.actions,
        ...reraised,
        ...escalated.actions,
        ...(await recordFleetHealthShown({ home, outcome: passed, port: fleetHealthShown })),
      ],
    },
    stageFaulted: escalated.faulted,
  };
}

/**
 * Each lost notice's note raised again after a fired pass (`../../../monitor/noticeReraise.ts`). The owner's Later reads as
 * `dismissed` in the note's standing, so it is left down. Off macOS there is no note to lose and a raise only reports
 * the platform, so every tick would claim a raise.
 *
 * @param passed the fired pass
 * @param open the open steps read before it
 * @param raiseNote the pass's own raiser
 * @param holds the Later and snooze stores each note's standing asks, and the owner's mutes and holds until worse
 * @returns one row per note raised again or refused
 */
async function reraisedNotices({
  holds,
  home,
  now,
  open,
  passed,
  platform,
  raiseNote,
}: {
  holds: HandHoldPorts & KindAnswerPorts;
  home: string;
  now: () => string;
  open: readonly HandStep[];
  passed: PassOutcome;
  platform: string;
  raiseNote: NoteRaiser;
}): Promise<readonly PassAction[]> {
  if (macosOnly({ platform }) !== undefined) {
    return [];
  }
  return reraiseLostNotices({
    owed: noticesToReraise({ open, outcome: passed }),
    raiseNote,
    standing: async ({ id }) =>
      (await monitorNoteStanding({ clock: now, holds, home, id })).mapErr((error) => error.message),
  });
}
