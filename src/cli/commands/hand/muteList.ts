/**
 * `hand mute list` — every mute, every hold until worse, every entry that would not read and every press a register
 * would not take, each named with the remove that reverses it. The verb's other actions live in `./mute.ts`.
 */
import { kindAnswerLabel, readHomeKindAnswerMarkers } from "../../../hand/kindAnswers.js";
import type { EscalationHold } from "../../../monitor/escalationHolds.js";
import type { KindAnswerRead } from "../../../monitor/kindAnswerFiles.js";
import type { NoteMute } from "../../../monitor/noteMutes.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";

import type { HandDeps } from "./deps.js";

/**
 * Name every mute and every escalation hold, every entry that would not read, and every press a register would not
 * take — each still keeps a note down, so each is named with the remove that reverses it. A register that will not
 * answer is named and fails the verb, and lists nothing of its own — in `--json` its fields are `null`, never an empty
 * list — while the other register and every waiting press are still listed, since a press waiting on the broken
 * register is exactly what the owner needs to see. "None" is never printed over a read that did not happen.
 *
 * @param json print one JSON line instead of the sentences
 * @param pressProblems how many presses this run could not honour — each already diagnosed, each a failure here
 * @returns 0, or 1 while a register will not answer, an entry will not read, a press waits unrecorded, or a press
 * could not be honoured
 */
export async function listMutes({
  deps,
  home,
  json,
  pressProblems,
}: {
  deps: HandDeps;
  home: string;
  json: boolean;
  pressProblems: number;
}): Promise<number> {
  const muteRead = await deps.noteMutes.read({ home });
  const holdRead = await deps.escalationHolds.read({ home });
  const pending = readHomeKindAnswerMarkers({ home });
  if (pending.isErr()) {
    deps.writeDiagnostic(`hand mute: ${pending.error.message}`);
    return EXIT_ERROR;
  }
  const presses = pending.value;
  const mutes = muteRead.isOk() ? muteRead.value : undefined;
  const holds = holdRead.isOk() ? holdRead.value : undefined;
  const problems = [
    ...(muteRead.isErr() ? [muteRead.error.message] : muteRead.value.problems.map((problem) => problem.message)),
    ...(holdRead.isErr() ? [holdRead.error.message] : holdRead.value.problems.map((problem) => problem.message)),
  ];
  problems.forEach((message) => {
    deps.writeDiagnostic(`hand mute: ${message}`);
  });
  const failed = problems.length > 0 || presses.length > 0 || pressProblems > 0;
  const code = failed ? EXIT_ERROR : EXIT_OK;
  if (json) {
    deps.writeOut(
      JSON.stringify({
        holds: holds === undefined ? null : holds.records,
        mutes: mutes === undefined ? null : mutes.records,
        pendingPresses: presses.map((marker) => ({ answer: marker.answer, stepId: marker.id })),
        unreadable: {
          holds: holds === undefined ? null : holds.unreadable,
          mutes: mutes === undefined ? null : mutes.unreadable,
        },
      }),
    );
    return code;
  }
  const lines = [
    ...(mutes === undefined ? [] : muteLines({ mutes })),
    ...(holds === undefined ? [] : holdLines({ holds })),
    ...presses.map(
      (marker) =>
        `pressed, not recorded: ${kindAnswerLabel({ answer: marker.answer })} on ${marker.id} keeps its note down — the next pass records it once the store writes, \`slopweaver hand mute remove ${marker.id}\` discards it`,
    ),
  ];
  // A store that would not list, or a press that would not read, may hide a mute, so "none" needs every read whole.
  if (lines.length === 0 && !failed) {
    deps.writeOut("hand mute: no kind is muted and no note is held until it gets worse");
    return code;
  }
  lines.forEach((line) => {
    deps.writeOut(`hand mute: ${line}`);
  });
  return code;
}

/**
 * Every mute's line, then every unreadable mute entry's.
 *
 * @param mutes the mutes register as read
 * @returns the lines
 */
function muteLines({ mutes }: { mutes: KindAnswerRead<NoteMute> }): readonly string[] {
  return [
    ...mutes.records.map((mute) => muteLine({ mute })),
    ...mutes.unreadable.map((key) => `muted (record unreadable): ${key} — \`slopweaver hand mute remove ${key}\``),
  ];
}

/**
 * Every hold's line, then every unreadable hold entry's.
 *
 * @param holds the holds register as read
 * @returns the lines
 */
function holdLines({ holds }: { holds: KindAnswerRead<EscalationHold> }): readonly string[] {
  return [
    ...holds.records.map((hold) => holdLine({ hold })),
    ...holds.unreadable.map(
      (key) => `held until worse (record unreadable): ${key} — \`slopweaver hand mute remove ${key}\``,
    ),
  ];
}

/**
 * One mute's line.
 *
 * @param mute the mute
 * @returns the line
 */
function muteLine({ mute }: { mute: NoteMute }): string {
  const from = mute.from.kind === "note" ? `pressed on ${mute.from.stepId}` : "set with hand mute add";
  return `muted: ${mute.monitorId} since ${mute.mutedIso} (${from}) — \`slopweaver hand mute remove ${mute.monitorId}\``;
}

/**
 * One escalation hold's line.
 *
 * @param hold the hold
 * @returns the line
 */
function holdLine({ hold }: { hold: EscalationHold }): string {
  const against =
    hold.state.kind === "pending" ? "waiting for its first reading" : `against ${String(hold.state.baseline)}`;
  return `held until worse: ${hold.base} (${hold.monitorId}, ${against}) — \`slopweaver hand show ${hold.stepId}\` draws it now, \`slopweaver hand mute remove ${hold.base}\` releases it`;
}
