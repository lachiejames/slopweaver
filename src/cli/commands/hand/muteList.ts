/**
 * `hand mute list` — every mute, every hold until worse, every entry that would not read and every press a register
 * would not take, each named with the remove that reverses it. The verb's other actions live in `./mute.ts`.
 */
import { type KindAnswerMarker, kindAnswerLabel, readHomeKindAnswerMarkers } from "../../../hand/kindAnswers.js";
import type { Result } from "../../../lib/result.js";
import type { KindAnswerStoreError } from "../../../monitor/errors.js";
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
  const mutes = registerRead({ read: await deps.noteMutes.read({ home }) });
  const holds = registerRead({ read: await deps.escalationHolds.read({ home }) });
  const pending = readHomeKindAnswerMarkers({ home });
  if (pending.isErr()) {
    deps.writeDiagnostic(`hand mute: ${pending.error.message}`);
    return EXIT_ERROR;
  }
  const presses = pending.value;
  const problems = [...mutes.problems, ...holds.problems];
  problems.forEach((message) => {
    deps.writeDiagnostic(`hand mute: ${message}`);
  });
  const failed = problems.length > 0 || presses.length > 0 || pressProblems > 0;
  const code = failed ? EXIT_ERROR : EXIT_OK;
  if (json) {
    deps.writeOut(listJson({ holds: holds.read, mutes: mutes.read, presses }));
    return code;
  }
  const lines = [
    ...muteLines({ mutes: mutes.read }),
    ...holdLines({ holds: holds.read }),
    ...presses.map((marker) => pressLine({ marker })),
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
 * One register's read, split into what it holds and what it could not say: an outage is one problem and no read, an
 * entry that would not read is one problem beside the read.
 *
 * @param read what the register's port answered
 * @returns the read, or undefined when the register would not answer, and every problem as its message
 */
function registerRead<T>({ read }: { read: Result<KindAnswerRead<T>, KindAnswerStoreError> }): {
  readonly read: KindAnswerRead<T> | undefined;
  readonly problems: readonly string[];
} {
  if (read.isErr()) {
    return { problems: [read.error.message], read: undefined };
  }
  return { problems: read.value.problems.map((problem) => problem.message), read: read.value };
}

/**
 * The `--json` line: a register that would not answer is `null`, never an empty list.
 *
 * @param mutes the mutes register's read, or undefined when it would not answer
 * @param holds the holds register's read, or undefined when it would not answer
 * @param presses every press still waiting in the marker directory
 * @returns the JSON line
 */
function listJson({
  mutes,
  holds,
  presses,
}: {
  mutes: KindAnswerRead<NoteMute> | undefined;
  holds: KindAnswerRead<EscalationHold> | undefined;
  presses: readonly KindAnswerMarker[];
}): string {
  return JSON.stringify({
    holds: holds === undefined ? null : holds.records,
    mutes: mutes === undefined ? null : mutes.records,
    pendingPresses: presses.map((marker) => ({ answer: marker.answer, stepId: marker.id })),
    unreadable: {
      holds: holds === undefined ? null : holds.unreadable,
      mutes: mutes === undefined ? null : mutes.unreadable,
    },
  });
}

/**
 * One press no register has taken yet, with the remove that discards it.
 *
 * @param marker the press
 * @returns the line
 */
function pressLine({ marker }: { marker: KindAnswerMarker }): string {
  return `pressed, not recorded: ${kindAnswerLabel({ answer: marker.answer })} on ${marker.id} keeps its note down — the next pass records it once the store writes, \`slopweaver hand mute remove ${marker.id}\` discards it`;
}

/**
 * Every mute's line, then every unreadable mute entry's — none when the register would not answer.
 *
 * @param mutes the mutes register as read, or undefined when it would not answer
 * @returns the lines
 */
function muteLines({ mutes }: { mutes: KindAnswerRead<NoteMute> | undefined }): readonly string[] {
  if (mutes === undefined) {
    return [];
  }
  return [
    ...mutes.records.map((mute) => muteLine({ mute })),
    ...mutes.unreadable.map((key) => `muted (record unreadable): ${key} — \`slopweaver hand mute remove ${key}\``),
  ];
}

/**
 * Every hold's line, then every unreadable hold entry's — none when the register would not answer.
 *
 * @param holds the holds register as read, or undefined when it would not answer
 * @returns the lines
 */
function holdLines({ holds }: { holds: KindAnswerRead<EscalationHold> | undefined }): readonly string[] {
  if (holds === undefined) {
    return [];
  }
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
