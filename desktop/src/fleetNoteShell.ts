/**
 * The fleet's floating note, applied to Electron: decide from one reading whether the note is up, record each time it
 * comes up and goes in the shell's event log (`fleetNoteRecord.ts`), then hand the window its page (`fleetWindows.ts`).
 * `fleetShell.ts` owns the reading and the episode this reads from.
 */
import { logDesktopEvent } from "./eventLogShell";
import { stallNoteHeld } from "./fleetAutomation";
import type { FleetHealth } from "./fleetHealth";
import {
  type FleetNoteHideWhy,
  type FleetNoteNext,
  type FleetNoteShown,
  fleetNoteEvents,
  fleetNoteShownOf,
} from "./fleetNoteRecord";
import { fleetNoteUrl } from "./fleetPage";
import { drawFleetNote } from "./fleetWindows";

/** The floating note on screen, as last recorded to the event log; memory only. */
let noteShown: FleetNoteShown | undefined;

/**
 * Remember what note is up now, and append the lines its change makes to the shell's event log. A `raised` line is
 * the shell deciding to raise the note, just before its window is made or loaded — not proof macOS drew it.
 *
 * @param next the note this redraw leaves up, or why it leaves none
 */
function recordNote({ next }: { next: FleetNoteNext }): void {
  const before = noteShown;
  noteShown = "shown" in next ? next.shown : undefined;
  for (const entry of fleetNoteEvents({ atMs: Date.now(), before, next })) {
    logDesktopEvent({ entry });
  }
}

/**
 * Show the floating note for the one hand step, or take it down when there is none the owner has not closed — or while it
 * is the shell's own "Start recovery again" and the fleet has not yet stood down past the hold. Each note is recorded
 * before the window is touched, so a close that reports back at once finds it accounted for.
 *
 * @param health the reading as the page shows it, or `undefined` before any
 * @param dismissedStep the step the owner pressed "Not now" on
 * @param downSinceMs when this episode first read down, for the stall note's hold
 */
export function drawNoteFrom({
  health,
  dismissedStep,
  downSinceMs,
}: {
  health: FleetHealth | undefined;
  dismissedStep: string | null;
  downSinceMs: number | undefined;
}): void {
  const step = health?.reason.handStep;
  const url = health === undefined ? undefined : fleetNoteUrl({ health, timeZone: undefined });
  if (step === undefined || url === undefined) {
    recordNote({ next: { hidden: "cleared" } });
    drawFleetNote({ url: undefined });
    return;
  }
  // A dismissed step reads as dismissed even while the stall hold would also hide it: the owner's press is the reason.
  let hidden: FleetNoteHideWhy | undefined;
  if (step.id === dismissedStep) {
    hidden = "dismissed";
  } else if (stallNoteHeld({ downSinceMs, nowMs: Date.now(), step })) {
    hidden = "held";
  }
  if (hidden !== undefined) {
    recordNote({ next: { hidden } });
    drawFleetNote({ url: undefined });
    return;
  }
  recordNote({ next: { shown: fleetNoteShownOf({ step }) } });
  drawFleetNote({ url });
}

/**
 * The note up now closed out from under the shell — the owner's close button, or the app quitting — so it is down
 * until the next redraw raises it again. The shell's own take-down never reports here; it recorded itself.
 */
export function fleetNoteClosed(): void {
  recordNote({ next: { hidden: "closed" } });
}
