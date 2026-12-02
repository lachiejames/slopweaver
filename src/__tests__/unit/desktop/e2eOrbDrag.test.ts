import { describe, expect, it } from "vitest";

import {
  type E2eOrbDragSeen,
  type E2eOrbEdgeEvent,
  type E2eOrbEdgeSeen,
  orbDragBreaks,
  orbEdgeBreaks,
  orbEdgeReading,
} from "../../../desktop/e2eOrbDrag.js";

/**
 * Frame starts every `gap` milliseconds.
 *
 * @param count how many frames
 * @param gap the milliseconds between two
 * @returns the starts
 */
function steadyFrames({ count, gap }: { count: number; gap: number }): readonly number[] {
  return Array.from({ length: count }, (_unused, index) => index * gap);
}

/** A drag as the owner asked for it: sixty frames a second, one size, one re-fit, nothing moved, home again. */
const SMOOTH: E2eOrbDragSeen = {
  backAt: { x: 1464, y: 924 },
  frameTimes: steadyFrames({ count: 60, gap: 16.7 }),
  heldAt: { x: 110, y: 143 },
  keptBack: "default",
  releasedAt: { x: 110.4, y: 143 },
  restAt: { x: 1464, y: 924 },
  visibleWhileHeld: 0,
  widgetSizes: Array.from({ length: 60 }, () => "448x600"),
  windowBounds: ["1016,324,496,648", "32,33,1480,939", "32,33,1480,939"],
};

describe("orbDragBreaks", () => {
  it("finds nothing in a smooth drag that comes home", () => {
    expect(orbDragBreaks({ seen: SMOOTH })).toEqual([]);
  });

  it("names a drag at about five frames a second, as the owner saw it", () => {
    expect(orbDragBreaks({ seen: { ...SMOOTH, frameTimes: steadyFrames({ count: 12, gap: 200 }) } })).toEqual([
      "the drag drew about 5 frames a second (median frame 200ms, over 34ms)",
      "one frame of the drag took 200ms, over 150ms",
    ]);
  });

  it("names one long hitch in an otherwise smooth drag", () => {
    const frameTimes = [...steadyFrames({ count: 30, gap: 16 }), 30 * 16 + 400];
    expect(orbDragBreaks({ seen: { ...SMOOTH, frameTimes } })).toEqual([
      "one frame of the drag took 416ms, over 150ms",
    ]);
  });

  it("refuses to call a drag of too few frames smooth", () => {
    expect(orbDragBreaks({ seen: { ...SMOOTH, frameTimes: [0, 16, 32] } })).toEqual([
      "the drag drew 3 frame(s), too few to judge it smooth",
    ]);
  });

  it("names the widget resizing mid-drag as a flicker", () => {
    const widgetSizes = ["448x600", "448x600", "448x420", "448x600"];
    expect(orbDragBreaks({ seen: { ...SMOOTH, widgetSizes } })).toEqual([
      "the widget changed size 1 time(s) mid-drag (448x600 → 448x420), a flicker",
    ]);
  });

  it("names the window re-fitting more than once mid-drag", () => {
    const windowBounds = ["1016,324,496,648", "32,33,1480,939", "32,33,1480,832", "32,33,1480,939"];
    expect(orbDragBreaks({ seen: { ...SMOOTH, windowBounds } })).toEqual([
      "the window re-fit 2 times mid-drag, where once at its start is all it needs",
    ]);
  });

  it("names the card still drawn while the orb is held in the top left", () => {
    expect(orbDragBreaks({ seen: { ...SMOOTH, visibleWhileHeld: 1 } })).toEqual([
      "1 part(s) of the widget besides the orb stayed drawn while held in the top left, where the card is cut off past the window's edges",
    ]);
  });

  it("names a release that moves the orb", () => {
    expect(orbDragBreaks({ seen: { ...SMOOTH, releasedAt: { x: 110, y: 147 } } })).toEqual([
      "letting go moved the orb 4.0 points from where the drag showed it",
    ]);
  });

  it("names an orb that cannot come back down to where it rested", () => {
    expect(orbDragBreaks({ seen: { ...SMOOTH, backAt: { x: 1464, y: 817 }, keptBack: "at:48:48" } })).toEqual([
      "dragged back into the corner the orb rested 107.0 points from where it had always rested",
      'dragged back into the corner the page kept "at:48:48", not its default place',
    ]);
  });

  it("names a page that kept nothing at all", () => {
    expect(orbDragBreaks({ seen: { ...SMOOTH, keptBack: null } })).toEqual([
      "dragged back into the corner the page kept null, not its default place",
    ]);
  });
});

/**
 * One event the page heard on a leg.
 *
 * @param leg the leg under way
 * @param type the event's type
 * @param buttons the buttons the page read on it
 * @param captured whether the orb held the pointer after it
 * @returns the event
 */
function heard({
  leg,
  type,
  buttons = 1,
  captured = true,
}: {
  leg: string;
  type: string;
  buttons?: number;
  captured?: boolean;
}): E2eOrbEdgeEvent {
  return { buttons, captured, leg, type };
}

/** A leg past the edge as the fix intends it: pressed, the re-fit's loss taken back, out, in held, let go. */
const OUT_AND_BACK: readonly E2eOrbEdgeEvent[] = [
  heard({ leg: "out-and-back", type: "pointerdown" }),
  heard({ leg: "out-and-back", type: "gotpointercapture" }),
  heard({ leg: "out-and-back", type: "pointermove" }),
  heard({ captured: false, leg: "out-and-back", type: "lostpointercapture" }),
  heard({ leg: "out-and-back", type: "gotpointercapture" }),
  heard({ leg: "out-and-back", type: "mouseleave" }),
  heard({ leg: "out-and-back", type: "mouseenter" }),
  heard({ leg: "out-and-back", type: "pointermove" }),
  heard({ buttons: 0, captured: false, leg: "out-and-back", type: "pointerup" }),
];

describe("orbEdgeReading", () => {
  it("reads a recaptured leg with its release heard and nothing buttonless while held", () => {
    expect(orbEdgeReading({ events: OUT_AND_BACK })).toEqual({
      buttonlessWhileHeld: [],
      legs: [{ leg: "out-and-back", lost: 1, regained: 1, upHeard: true }],
    });
  });

  it("names a buttonless entry and move heard while the button was still down", () => {
    const events = [
      ...OUT_AND_BACK.slice(0, 6),
      heard({ buttons: 0, leg: "out-and-back", type: "mouseenter" }),
      heard({ buttons: 0, captured: false, leg: "out-and-back", type: "pointermove" }),
      ...OUT_AND_BACK.slice(7),
    ];
    expect(orbEdgeReading({ events }).buttonlessWhileHeld).toEqual([
      heard({ buttons: 0, leg: "out-and-back", type: "mouseenter" }),
      heard({ buttons: 0, captured: false, leg: "out-and-back", type: "pointermove" }),
    ]);
  });

  it("never counts the release itself, or what follows it, as buttonless while held", () => {
    const events = [...OUT_AND_BACK, heard({ buttons: 0, leg: "out-and-back", type: "pointermove" })];
    expect(orbEdgeReading({ events }).buttonlessWhileHeld).toEqual([]);
  });

  it("reads a let-go-outside leg whose capture was never taken back and whose release never came", () => {
    const events = [
      heard({ leg: "let-go-outside", type: "pointerdown" }),
      heard({ captured: false, leg: "let-go-outside", type: "lostpointercapture" }),
      heard({ captured: false, leg: "let-go-outside", type: "mouseleave" }),
    ];
    expect(orbEdgeReading({ events }).legs).toEqual([{ leg: "let-go-outside", lost: 1, regained: 0, upHeard: false }]);
  });

  it("counts a capture got at the press as no recapture", () => {
    const events = [
      heard({ leg: "up-and-hold", type: "pointerdown" }),
      heard({ leg: "up-and-hold", type: "gotpointercapture" }),
      heard({ leg: "up-and-hold", type: "pointerup" }),
    ];
    expect(orbEdgeReading({ events }).legs).toEqual([{ leg: "up-and-hold", lost: 0, regained: 0, upHeard: true }]);
  });

  it("reads nothing from no events", () => {
    expect(orbEdgeReading({ events: [] })).toEqual({ buttonlessWhileHeld: [], legs: [] });
  });
});

/** Both edge legs ending as the owner's hand would: carried back to the pointer, and let go out there. */
const EDGE_ENDED: E2eOrbEdgeSeen = {
  events: OUT_AND_BACK,
  letGoOutsideCrossed: true,
  letGoOutsideHeldToRelease: true,
  letGoOutsideStillFitted: false,
  outAndBackAimedAt: { x: 756, y: 502 },
  outAndBackHeldAt: { x: 757, y: 503 },
};

describe("orbEdgeBreaks", () => {
  it("finds nothing when the held drag came back to the pointer and the outside release ended the drag", () => {
    expect(orbEdgeBreaks({ seen: EDGE_ENDED })).toEqual([]);
  });

  it("names a held drag dropped past the edge, the orb back where it rested", () => {
    expect(orbEdgeBreaks({ seen: { ...EDGE_ENDED, outAndBackHeldAt: { x: 1464, y: 924 } } })).toEqual([
      "taken past the window's edge and back while held, the orb was drawn 824.2 points from the pointer before it was let go: the drag was dropped while the button was still down",
    ]);
  });

  it("names a drag let go past the edge that stayed held", () => {
    expect(orbEdgeBreaks({ seen: { ...EDGE_ENDED, letGoOutsideStillFitted: true } })).toEqual([
      "let go past the window's edge, the drag stayed held: the window kept the drag's bounds",
    ]);
  });

  it("names a drag dropped on its way out, never reading it as one the release ended", () => {
    expect(orbEdgeBreaks({ seen: { ...EDGE_ENDED, letGoOutsideHeldToRelease: false } })).toEqual([
      "taken past the window's edge to be let go there, the drag was dropped before the button was let go",
    ]);
  });

  it("names a let-go leg whose drag never grew the window, so its end was never measured", () => {
    const seen = { ...EDGE_ENDED, letGoOutsideCrossed: false, letGoOutsideHeldToRelease: false };
    expect(orbEdgeBreaks({ seen })).toEqual([
      "taken down to be let go past the window's edge, the drag never grew the window: its end went unmeasured",
    ]);
  });
});
