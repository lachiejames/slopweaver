/**
 * What `session close-done` reads as a slug's work being over — pure. The planner (`./closeDone.ts`) carries why each
 * anchor counts; this is the one reader of a slug's run journal and doc into that evidence.
 */
import { derivedRowState } from "../handover/derivedRowState.js";
import { type HandoverDoc, isTerminalDocStatus } from "../handover/doc.js";
import type { RunEvent, RunState } from "../handover/ledger.js";
import type { DoneEvidence } from "./dispatchDoneEvidence.js";

/**
 * The event kinds that close a run cycle — the four `../handover/ledger.ts`'s phase fold moves to `closed` on. A closed
 * phase was set by one of them, so the last one in the journal is the current cycle's.
 */
const CLOSING_KINDS: ReadonlySet<RunEvent["kind"]> = new Set(["finished", "closed", "abandoned", "orphaned"]);

/**
 * Whether a slug's run and doc say its work is over, and which of the three anchors says so.
 *
 * The run journal gates everything: an open or waiting run is never done, and a journal that could not be
 * read answers `undefined` rather than letting the doc decide alone. A journal that was never started is not
 * `run-closed` either: `runStateOf` reports `closed` for an empty journal, so an ended cycle (at least one entry) is
 * told apart from no cycle at all.
 *
 * @param run the slug's derived run state, or `undefined` when its journal could not be read
 * @param doc the slug's board doc, or `undefined` when the board does not carry it
 * @param events the journal the run state was folded from, which names the closing event's instant
 * @returns the evidence, or `undefined` when nothing on disk says the work is done
 */
export function doneEvidenceOf({
  run,
  doc,
  events,
}: {
  run: RunState | undefined;
  doc: HandoverDoc | undefined;
  events: readonly RunEvent[];
}): DoneEvidence | undefined {
  if (run?.phase !== "closed") {
    return undefined;
  }
  if (run.entries > 0) {
    // The instant the cycle ENDED is its closing event's, never its last line's: an artifact, ruling or tag written
    // after the finish leaves the run closed but would carry the end forward past a submission that came after it.
    const ended = events.findLast((event) => CLOSING_KINDS.has(event.kind));
    if (ended === undefined) {
      return undefined;
    }
    return { endedAtIso: ended.atIso, kind: "run-closed" };
  }
  // Both remaining anchors read the row's DERIVED state rather than its front-matter lines: a settlement now
  // arrives as a `settled` event, and a `status:` line is the row's declared intent rather than what happened
  // to it. `../handover/derivedRowState.ts` falls back to those lines for every row settled before that was
  // true, so this branch answers exactly as it did for the whole existing board.
  const derived = doc === undefined ? undefined : derivedRowState({ doc, events });
  if (derived?.settlement !== undefined) {
    return { kind: "ask-settled", settlement: derived.settlement };
  }
  if (derived !== undefined && isTerminalDocStatus(derived.status)) {
    return { kind: "doc-terminal", status: derived.status };
  }
  return undefined;
}
