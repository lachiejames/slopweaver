/**
 * THE KIND ANSWERS, APPLIED — whether an AUTOMATIC raise of one step's note is kept down by the owner's mute of its kind
 * or the owner's "When it gets worse" hold on its subject (the `hand-note-mutes` and `hand-escalation-holds` registers,
 * `./kindAnswerStore.ts`), and where a note stands once those count.
 *
 * Asked by every automatic raise: a floating monitor's arrival (`monitor check`), a lost notice's re-raise, `hand
 * push`'s arrival note and `hand wake`'s lapsed snooze. Never by `hand show` or `hand post`, which the owner or a session
 * asked for by name. Nothing here touches the card: it is posted, on the Queue and in `hand list` either way.
 *
 * A register that will not answer is a typed refusal here, never "not muted" or "not held": the raise it gates is
 * refused with the reason, and a standing read names it as unreadable.
 */
import type { HandStepError } from "../hand/errors.js";
import { type KindAnswerMarker, kindAnswerLabel, readHomeKindAnswerMarkers } from "../hand/kindAnswers.js";
import { type NoteStanding, noteStanding } from "../hand/note/standing.js";
import type { HandHoldPorts } from "../hand/statePorts.js";
import type { HandStep } from "../hand/step.js";
import { err, ok, type Result } from "../lib/result.js";

import type { KindAnswerStoreError } from "./errors.js";
import { monitorOfStep, monitorOfStepId } from "./noteAnswers.js";
import type { NoteRaiser } from "./passPost.js";
import { occurrenceBase } from "./registry.js";
import type { KindAnswerPorts } from "./statePorts.js";
import type { MonitorId } from "./types.js";

/**
 * Why an automatic raise of this step's note is kept down, or `undefined` when nothing the owner said keeps it down.
 *
 * @param home the state home both registers are kept for
 * @param step the step an automatic raise is about to draw
 * @param kindAnswers the owner's mutes and holds until worse
 * @returns the phrase a pass or a push prints in place of the note, undefined, or the register that would not answer
 */
export async function noteKeptDown({
  home,
  step,
  kindAnswers,
}: {
  home: string;
  step: HandStep;
  kindAnswers: KindAnswerPorts;
}): Promise<Result<string | undefined, KindAnswerStoreError>> {
  const definition = monitorOfStep({ step });
  // A notice's note is its only delivery — it sits on no list — so no record, however it came to stand, keeps it down.
  if (definition === undefined || definition.notice !== undefined) {
    return ok(undefined);
  }
  const muted = await kindAnswers.noteMutes.stands({ home, key: definition.id });
  if (muted.isErr()) {
    return err(muted.error);
  }
  if (muted.value) {
    return ok(
      `kept down — you muted ${definition.id}'s note (\`slopweaver hand mute remove ${definition.id}\` brings it back); the card stands`,
    );
  }
  const base = occurrenceBase({ id: step.id });
  const held = await kindAnswers.escalationHolds.stands({ home, key: base });
  if (held.isErr()) {
    return err(held.error);
  }
  if (held.value) {
    return ok("kept down until it reads worse — you asked to be told only then; the card stands");
  }
  const pending = pendingPressFor({ base, home, monitorId: definition.id });
  // A marker directory that will not list may hold the owner's press, and a raise would clear it: fail closed.
  if (pending.isErr()) {
    return ok(
      `kept down — ${pending.error.message}, and a press of yours may stand there (\`slopweaver hand mute list\` names it); the card stands`,
    );
  }
  if (pending.value !== undefined) {
    return ok(
      `kept down — your ${kindAnswerLabel({ answer: pending.value.answer })} on ${pending.value.id} is not recorded yet (\`slopweaver hand mute list\` says why); the card stands`,
    );
  }
  return ok(undefined);
}

/**
 * A kind-answer press still in the marker directory that speaks for this note: a Never on any card of its kind, or a
 * When it gets worse on any card of its subject. A press stays there only while its register would not take it, and a
 * raise clears its own step's markers, so a gate that ignored it would let the next raise erase the owner's answer.
 *
 * @param home the state home
 * @param monitorId the note's monitor kind
 * @param base the note's occurrence base
 * @returns the press, undefined when none waits, or why the marker directory is unavailable or would not list — one
 * may stand there
 */
function pendingPressFor({
  home,
  monitorId,
  base,
}: {
  home: string;
  monitorId: MonitorId;
  base: string;
}): Result<KindAnswerMarker | undefined, HandStepError> {
  return readHomeKindAnswerMarkers({ home }).map((markers) =>
    markers.find((marker) => {
      if (marker.answer === "mute-kind") {
        return monitorOfStepId({ id: marker.id })?.id === monitorId;
      }
      return occurrenceBase({ id: marker.id }) === base;
    }),
  );
}

/**
 * An automatic raiser that asks {@link noteKeptDown} first: a note the owner muted or holds until worse answers `ok` with
 * why it stayed down, so the pass's row says so and never reads as a failed raise. A register that would not answer
 * refuses the raise with its reason — no note is drawn over an answer that could not be read.
 *
 * @param home the state home both registers are kept for
 * @param raiseNote the raw raiser it wraps
 * @param kindAnswers the owner's mutes and holds until worse
 * @returns the gated raiser
 */
export function keptDownRaiser({
  home,
  raiseNote,
  kindAnswers,
}: {
  home: string;
  raiseNote: NoteRaiser;
  kindAnswers: KindAnswerPorts;
}): NoteRaiser {
  return async ({ step, level }) => {
    const keptDown = await noteKeptDown({ home, kindAnswers, step });
    if (keptDown.isErr()) {
      return err(keptDown.error.message);
    }
    if (keptDown.value !== undefined) {
      return ok(keptDown.value);
    }
    return raiseNote({ level, step });
  };
}

/**
 * Where one step's note stands with the owner's kind answers counted: {@link noteStanding}, except that a note ABSENT
 * because the owner muted its kind or holds it until worse reads `dismissed` — the owner took it down, so nothing should raise it
 * again or refuse a tick for its absence. Resolved by the id's prefix alone: every caller asks about a monitor card.
 *
 * @param id the step's id
 * @param home the state home
 * @param holds the Later and snooze stores {@link noteStanding} asks, and the owner's mutes and holds until worse
 * @param clock the instant the note's beat is judged at
 * @returns the standing, or the failure to read the note's files or registers — a kind-answer register's own typed
 * failure, an outage or an entry that would not read, as it came
 */
export async function monitorNoteStanding({
  id,
  home,
  holds,
  clock,
}: {
  id: string;
  home: string;
  holds: HandHoldPorts & KindAnswerPorts;
  clock: () => string;
}): Promise<Result<NoteStanding, HandStepError | KindAnswerStoreError>> {
  const standing = await noteStanding({ clock, holds, home, id });
  if (standing.isErr() || standing.value !== "absent") {
    return standing;
  }
  const definition = monitorOfStepId({ id });
  if (definition === undefined || definition.notice !== undefined) {
    return standing;
  }
  // A register entry that will not read keeps the note down, fail closed — but a reader judging where the note stands
  // must NAME that, never pass it off as the owner's dismissal: the suppression may stand behind the failure, or may not.
  // A register that will not answer at all is the same: named, never read as "nothing muted".
  const mutes = await holds.noteMutes.read({ home });
  if (mutes.isErr()) {
    return err(mutes.error);
  }
  const held = await holds.escalationHolds.read({ home });
  if (held.isErr()) {
    return err(held.error);
  }
  const [problem] = [...mutes.value.problems, ...held.value.problems];
  if (problem !== undefined) {
    return err(problem);
  }
  const base = occurrenceBase({ id });
  // The marker directory the same: a press may stand behind a list it refuses, so that is named too.
  const pending = pendingPressFor({ base, home, monitorId: definition.id });
  if (pending.isErr()) {
    return err(pending.error);
  }
  const keptDown =
    mutes.value.records.some((mute) => mute.monitorId === definition.id) ||
    held.value.records.some((hold) => hold.base === base) ||
    pending.value !== undefined;
  return keptDown ? ok("dismissed") : standing;
}
