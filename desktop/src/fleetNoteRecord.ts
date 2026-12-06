/**
 * The fleet's floating note, as the lines the shell's event log records of it: one `raised` line when a note for a
 * hand step comes up, and one `taken-down` line, naming why, when it goes. Before these, the note was the one
 * Slopweaver window that could stand on the owner's screen and leave no trace: only a step the owner dismissed
 * reached the saved fleet memory, so "what was that window" had no answer. `fleetShell.ts` applies it; the lines land
 * in `desktop-events.jsonl` beside `console-outage` (`desktopEventLog.ts`). Reproduce a reading:
 * `grep '"kind":"fleet-note"' ~/Library/Logs/Slopweaver/desktop-events.jsonl | tail -n 5`.
 *
 * A line carries the step's id, its action and its button label, never the note's body: a sign-in note names its
 * account's email, and the id and label already say which note it was.
 */
import type { FleetHandAction, FleetHandStep } from "./fleetHealth";

/** The note standing on screen now: which step it is for. */
export interface FleetNoteShown {
  readonly stepId: string;
  readonly action: FleetHandAction["kind"];
  readonly label: string;
}

/**
 * Why a redraw leaves no note up: its step no longer stands (`cleared`), the owner pressed "Not now" (`dismissed`),
 * the stall note is waiting out its hold (`held`), or its window closed under it (`closed` — the owner's close
 * button, or the app quitting).
 */
export type FleetNoteHideWhy = "cleared" | "dismissed" | "held" | "closed";

/** What one redraw leaves: a note up, or none and why. */
export type FleetNoteNext = { readonly shown: FleetNoteShown } | { readonly hidden: FleetNoteHideWhy };

/** One line of the shell's event log for the floating note. */
export interface FleetNoteEntry {
  readonly kind: "fleet-note";
  readonly atIso: string;
  readonly outcome: "raised" | "taken-down";
  readonly stepId: string;
  readonly action: FleetHandAction["kind"];
  readonly label: string;
  /** Why it went — `replaced` when a different step's note took its place; `null` on `raised`. */
  readonly why: FleetNoteHideWhy | "replaced" | null;
}

/**
 * What a hand step's note is, as the record names it.
 *
 * @param step the hand step the note is drawn for
 * @returns the shown note
 */
export function fleetNoteShownOf({ step }: { step: FleetHandStep }): FleetNoteShown {
  return { action: step.action.kind, label: step.label, stepId: step.id };
}

/**
 * The lines one redraw of the note records: a note coming up is `raised`, one going is `taken-down` with its reason,
 * and a different step's note replacing the one up is both, in that order. The same step redrawn — a changed body,
 * a later reading — is the same note and records nothing.
 *
 * @param before the note up before this redraw, or `undefined` when none was
 * @param next the note this redraw leaves up, or why it leaves none
 * @param atMs when the redraw happened
 * @returns the lines to append, oldest first
 */
export function fleetNoteEvents({
  before,
  next,
  atMs,
}: {
  before: FleetNoteShown | undefined;
  next: FleetNoteNext;
  atMs: number;
}): readonly FleetNoteEntry[] {
  const atIso = new Date(atMs).toISOString();
  const line = ({ note, why }: { note: FleetNoteShown; why: FleetNoteEntry["why"] }): FleetNoteEntry => ({
    action: note.action,
    atIso,
    kind: "fleet-note",
    label: note.label,
    outcome: why === null ? "raised" : "taken-down",
    stepId: note.stepId,
    why,
  });
  if ("hidden" in next) {
    return before === undefined ? [] : [line({ note: before, why: next.hidden })];
  }
  if (before === undefined) {
    return [line({ note: next.shown, why: null })];
  }
  if (next.shown.stepId === before.stepId) {
    return [];
  }
  return [line({ note: before, why: "replaced" }), line({ note: next.shown, why: null })];
}
