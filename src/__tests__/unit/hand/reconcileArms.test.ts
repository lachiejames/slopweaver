/**
 * `groupMarkers` — the reconcile's whole decision over the markers a note left, before anything is written: Done on
 * an open step settles, Later defers, a snooze on an open step is recorded, and a Done on a step not open is HELD
 * while the register skipped a line and consumed once it reads clean.
 */
import { describe, expect, it } from "vitest";

import type { NoteMarker } from "../../../hand/note/markers.js";
import { groupMarkers } from "../../../hand/reconcileArms.js";

const OPEN = new Set(["open-step"]);

/** One marker at a fixed path. */
function marker({ id, answer }: { id: string; answer: "done" | "later" }): NoteMarker {
  return { answer, id, path: `/run/hand/dismiss/${id}.${answer}` };
}

const SNOOZE_OPEN: NoteMarker = { answer: "snooze", choice: "1h", id: "open-step", path: "/run/s1" };
const SNOOZE_GONE: NoteMarker = { answer: "snooze", choice: "1h", id: "gone-step", path: "/run/s2" };

describe("groupMarkers", () => {
  it("sorts every marker into its arm, in arrival order", () => {
    const markers = [
      marker({ answer: "done", id: "open-step" }),
      marker({ answer: "later", id: "gone-step" }),
      SNOOZE_OPEN,
      SNOOZE_GONE,
      marker({ answer: "done", id: "gone-step" }),
    ];
    expect(groupMarkers({ markers, openIds: OPEN, registerReadClean: true })).toEqual({
      consume: [SNOOZE_GONE, markers[4]],
      defer: [markers[1]],
      hold: [],
      settle: [markers[0]],
      snooze: [SNOOZE_OPEN],
    });
  });

  it("holds a Done naming no open step while the register skipped a line, rather than throwing the click away", () => {
    const done = marker({ answer: "done", id: "gone-step" });
    expect(groupMarkers({ markers: [done], openIds: OPEN, registerReadClean: false }).hold).toEqual([done]);
  });

  it("answers five empty arms for no markers", () => {
    expect(groupMarkers({ markers: [], openIds: OPEN, registerReadClean: true })).toEqual({
      consume: [],
      defer: [],
      hold: [],
      settle: [],
      snooze: [],
    });
  });
});
