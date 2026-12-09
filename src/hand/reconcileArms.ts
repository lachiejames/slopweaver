/**
 * What a reconcile does with each marker a note left — the whole decision, with no filesystem in it. The effectful
 * pass that acts on it is `./reconcile.ts`.
 */
import type { NoteMarker } from "./note/markers.js";

/** What a reconcile does with one marker. */
export type MarkerArm = "settle" | "hold" | "defer" | "snooze" | "consume";

/**
 * What one marker gets done to it.
 *
 * Pure, and its own function rather than a chain inside the loop, because the HOLD arm is the one branch
 * here whose cost is a lost click and the three-way choice is what a reader has to be able to hold. `defer`
 * and `consume` differ only in whether the id is reported: a **Later** press is a real answer the caller
 * names, while a marker for a step already settled elsewhere is housekeeping. A snooze on an open step is
 * recorded; one on a step no longer open is consumed — it only ever deferred, so it has nothing to hold.
 *
 * @param marker the one marker being classified
 * @param openIds every step id the register carries OPEN
 * @param registerReadClean whether the register read with no skipped line
 * @returns which arm this marker takes
 */
function markerDisposition({
  marker,
  openIds,
  registerReadClean,
}: {
  marker: NoteMarker;
  openIds: ReadonlySet<string>;
  registerReadClean: boolean;
}): MarkerArm {
  if (marker.answer === "later") {
    return "defer";
  }
  if (marker.answer === "snooze") {
    return openIds.has(marker.id) ? "snooze" : "consume";
  }
  if (openIds.has(marker.id)) {
    return "settle";
  }
  if (!registerReadClean) {
    return "hold";
  }
  return "consume";
}

/**
 * Every marker sorted into its arm, in one pure pass.
 *
 * The whole classification happens before anything is written or removed, which is what lets the reconcile
 * write every settling row FIRST and only then remove any marker file. Interleaved, an append that failed
 * halfway left earlier markers already deleted and their rows written — a partial pass nothing recorded.
 *
 * @param markers every marker on disk, in id order
 * @param openIds every step id the register carries OPEN
 * @param registerReadClean whether the register read with no skipped line
 * @returns the five arms, each in the order the markers arrived
 */
export function groupMarkers({
  markers,
  openIds,
  registerReadClean,
}: {
  markers: readonly NoteMarker[];
  openIds: ReadonlySet<string>;
  registerReadClean: boolean;
}): Readonly<Record<MarkerArm, readonly NoteMarker[]>> {
  const arms: Record<MarkerArm, NoteMarker[]> = {
    consume: [],
    defer: [],
    hold: [],
    settle: [],
    snooze: [],
  };
  for (const marker of markers) {
    arms[markerDisposition({ marker, openIds, registerReadClean })].push(marker);
  }
  return arms;
}
