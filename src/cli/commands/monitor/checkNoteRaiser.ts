/**
 * The note raiser `slopweaver monitor check` (`./check.ts`) hands the monitor pass: a floating monitor's newly posted
 * step raised through the hand register's own note.
 */
import { macosOnly, raiseHandNote } from "../../../hand/note/raise.js";
import { err, ok } from "../../../lib/result.js";
import { kindAnswerOffer } from "../../../monitor/noteAnswers.js";
import type { NoteRaiser } from "../../../monitor/pass.js";
import type { HandDeps } from "../hand/deps.js";

/**
 * The note raiser a floating monitor's newly posted steps go through: the hand register's own raise, at the
 * monitor's window level.
 *
 * `whenLive: "keep"` is what keeps `--push` from drawing a second panel: the push lane raises the top arrival
 * the same way, finds this step's note already wanted, and keeps it. Every other note stays up: a second arrival
 * in the same pass stacks in front of the first, in the next cascade slot (the owner's reversal).
 *
 * The raise judges liveness at the HAND clock, never at `--now`: it compares against file times the machine
 * wrote, so a replayed instant would read a note that just launched as long dead and draw another.
 *
 * @param hand the hand register's seams — clock, platform, launcher
 * @param home the state home the note's liveness files live under
 * @returns the raiser the pass calls once per newly posted floating step
 */
export function monitorNoteRaiser({ hand, home }: { hand: HandDeps; home: string }): NoteRaiser {
  return async ({ step, level }) => {
    const platform = macosOnly({ platform: hand.platform });
    if (platform !== undefined) {
      // A fact about the machine rather than a failed raise, reported exactly as `hand post` reports it.
      return ok(platform.message);
    }
    const raised = await raiseHandNote({
      holds: hand,
      home,
      kindAnswers: kindAnswerOffer({ step }),
      level,
      nowIso: hand.now(),
      run: hand.run,
      step,
      whenLive: "keep",
    });
    if (raised.isErr()) {
      return err(raised.error.message);
    }
    switch (raised.value.kind) {
      case "launched":
        return ok(`floating, top right in the cascade (slot ${String(raised.value.slot)})`);
      case "kept":
        return ok("already floating — its note is up, so no second one was drawn");
    }
  };
}
