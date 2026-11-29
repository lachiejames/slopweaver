import { describe, expect, it } from "vitest";

import { type OrbDragObservation, type OrbDragRoute, type OrbPointerAt, orbDragStep } from "../../lib/orbDragEnd";

/** Where a pointer reads before it moves: the re-fit's stale synthetic move repeats exactly this. */
const REST: OrbPointerAt = { client: { x: 400, y: 300 }, screen: { x: 1400, y: 900 } };
/** The same pointer really moved: another point in the window and on the screen. */
const MOVED: OrbPointerAt = { client: { x: 412, y: 296 }, screen: { x: 1412, y: 896 } };
/** The same cursor read after the re-fit moved the window under it: the screen point holds, the window's moved. */
const WINDOW_MOVED: OrbPointerAt = { client: { x: 380, y: 260 }, screen: { x: 1400, y: 900 } };
/** A stale window point re-read against a window the re-fit moved: the window's point holds, the screen's moved. */
const RESCREENED: OrbPointerAt = { client: { x: 400, y: 300 }, screen: { x: 1380, y: 860 } };

/**
 * Walk a run of events through the step from a drag just crossed, as `orbDrag.ts` does, stopping at an abandon.
 *
 * @param events the pointer events in the order the page heard them
 * @returns every step's action, and the route the walk ended on
 */
function walk({ events }: { events: readonly OrbDragObservation[] }): {
  actions: readonly string[];
  route: OrbDragRoute;
} {
  const actions: string[] = [];
  let route: OrbDragRoute = "inside";
  for (const observation of events) {
    const step = orbDragStep({ observation, route });
    actions.push(step.action);
    route = step.route;
    if (step.action === "abandon") {
      break;
    }
  }
  return { actions, route };
}

describe("a capture lost mid-drag", () => {
  it("takes the pointer back while the orb is on the page: the shell's re-fit drops it in every drag", () => {
    expect(orbDragStep({ observation: { connected: true, kind: "capture-lost" }, route: "inside" })).toEqual({
      action: "recapture",
      route: "inside",
    });
  });

  it("abandons the drag once the orb has left the page", () => {
    expect(orbDragStep({ observation: { connected: false, kind: "capture-lost" }, route: "inside" })).toEqual({
      action: "abandon",
      route: "inside",
    });
  });
});

describe("a move mid-drag", () => {
  it("carries on when held and captured, on either route", () => {
    expect(
      orbDragStep({ observation: { at: REST, captured: true, kind: "move", primaryHeld: true }, route: "inside" }),
    ).toEqual({
      action: "continue",
      route: "inside",
    });
    expect(
      orbDragStep({ observation: { at: REST, captured: true, kind: "move", primaryHeld: true }, route: "outside" }),
    ).toEqual({ action: "continue", route: "outside" });
  });

  it("takes the pointer back when held with no capture, and puts the pointer on the page", () => {
    expect(
      orbDragStep({ observation: { at: REST, captured: false, kind: "move", primaryHeld: true }, route: "outside" }),
    ).toEqual({ action: "recapture", route: "inside" });
  });

  it("ends nothing when buttonless on the page: the re-fit synthesises exactly that move at a stale point", () => {
    expect(
      orbDragStep({ observation: { at: REST, captured: false, kind: "move", primaryHeld: false }, route: "inside" }),
    ).toEqual({ action: "continue", route: "inside" });
  });

  it("ends nothing when buttonless off the page either: the re-fit's synthetic move can land after a leave", () => {
    expect(
      orbDragStep({ observation: { at: REST, captured: false, kind: "move", primaryHeld: false }, route: "outside" }),
    ).toEqual({ action: "continue", route: "outside" });
  });
});

describe("the pointer crossing the page's edge mid-drag", () => {
  it("leaving the page ends nothing, so a drag into the shell's strip or another display carries on", () => {
    expect(orbDragStep({ observation: { kind: "leave" }, route: "inside" })).toEqual({
      action: "continue",
      route: "outside",
    });
  });

  it("coming back held carries on, on the page again", () => {
    expect(orbDragStep({ observation: { kind: "enter", primaryHeld: true }, route: "outside" })).toEqual({
      action: "continue",
      route: "inside",
    });
  });

  it("coming back with the button reported up ends nothing yet: the shell's re-fit makes the page hear exactly that", () => {
    expect(orbDragStep({ observation: { kind: "enter", primaryHeld: false }, route: "outside" })).toEqual({
      action: "continue",
      route: "returned-buttonless",
    });
  });

  it("the first move with the button up after that buttonless return ends nothing: the re-fit synthesises one", () => {
    expect(
      orbDragStep({
        observation: { at: REST, captured: false, kind: "move", primaryHeld: false },
        route: "returned-buttonless",
      }),
    ).toEqual({ action: "continue", route: { at: REST, kind: "returned-buttonless-moved" } });
  });

  it("a later buttonless move at another point abandons: it was let go where the page never heard it, and is moving", () => {
    expect(
      orbDragStep({
        observation: { at: MOVED, captured: false, kind: "move", primaryHeld: false },
        route: { at: REST, kind: "returned-buttonless-moved" },
      }),
    ).toEqual({ action: "abandon", route: { at: REST, kind: "returned-buttonless-moved" } });
  });

  it("a later buttonless move repeating the same point ends nothing: a stale move says nowhere new", () => {
    expect(
      orbDragStep({
        observation: { at: REST, captured: false, kind: "move", primaryHeld: false },
        route: { at: REST, kind: "returned-buttonless-moved" },
      }),
    ).toEqual({ action: "continue", route: { at: REST, kind: "returned-buttonless-moved" } });
  });

  it("a later buttonless move that moved in only the window's or only the screen's reading ends nothing", () => {
    expect(
      [WINDOW_MOVED, RESCREENED].map(
        (at) =>
          orbDragStep({
            observation: { at, captured: false, kind: "move", primaryHeld: false },
            route: { at: REST, kind: "returned-buttonless-moved" },
          }).action,
      ),
    ).toEqual(["continue", "continue"]);
  });

  it("a held move after that first buttonless move puts the pointer back on the page, forgetting the move", () => {
    const moved: OrbDragRoute = { at: REST, kind: "returned-buttonless-moved" };
    expect(
      orbDragStep({ observation: { at: MOVED, captured: true, kind: "move", primaryHeld: true }, route: moved }),
    ).toEqual({ action: "continue", route: "inside" });
  });

  it("a buttonless move that moved in only one reading becomes the point the next one is compared with", () => {
    expect(
      orbDragStep({
        observation: { at: WINDOW_MOVED, captured: false, kind: "move", primaryHeld: false },
        route: { at: REST, kind: "returned-buttonless-moved" },
      }),
    ).toEqual({ action: "continue", route: { at: WINDOW_MOVED, kind: "returned-buttonless-moved" } });
  });

  it("a leave after a buttonless move keeps its point, and a buttonless return picks it up again", () => {
    expect(
      orbDragStep({ observation: { kind: "leave" }, route: { at: REST, kind: "returned-buttonless-moved" } }),
    ).toEqual({ action: "continue", route: { at: REST, kind: "outside-after-buttonless-move" } });
    expect(
      orbDragStep({
        observation: { kind: "enter", primaryHeld: false },
        route: { at: REST, kind: "outside-after-buttonless-move" },
      }),
    ).toEqual({ action: "continue", route: { at: REST, kind: "returned-buttonless-moved" } });
  });

  it("out there, a buttonless move ends nothing but becomes the point, and a held enter or move clears it", () => {
    const outsideMoved: OrbDragRoute = { at: REST, kind: "outside-after-buttonless-move" };
    expect(
      orbDragStep({
        observation: { at: MOVED, captured: false, kind: "move", primaryHeld: false },
        route: outsideMoved,
      }),
    ).toEqual({ action: "continue", route: { at: MOVED, kind: "outside-after-buttonless-move" } });
    expect(orbDragStep({ observation: { kind: "enter", primaryHeld: true }, route: outsideMoved })).toEqual({
      action: "continue",
      route: "inside",
    });
    expect(
      orbDragStep({ observation: { at: MOVED, captured: true, kind: "move", primaryHeld: true }, route: outsideMoved }),
    ).toEqual({ action: "continue", route: "outside" });
  });

  it("a held enter after that buttonless return puts the pointer back on the page", () => {
    expect(orbDragStep({ observation: { kind: "enter", primaryHeld: true }, route: "returned-buttonless" })).toEqual({
      action: "continue",
      route: "inside",
    });
  });

  it("a held move after that buttonless return puts the pointer back on the page, taking it back when uncaptured", () => {
    expect(
      orbDragStep({
        observation: { at: REST, captured: true, kind: "move", primaryHeld: true },
        route: "returned-buttonless",
      }),
    ).toEqual({ action: "continue", route: "inside" });
    expect(
      orbDragStep({
        observation: { at: REST, captured: false, kind: "move", primaryHeld: true },
        route: "returned-buttonless",
      }),
    ).toEqual({ action: "recapture", route: "inside" });
  });

  it("a leave after that buttonless return is off the page again", () => {
    expect(orbDragStep({ observation: { kind: "leave" }, route: "returned-buttonless" })).toEqual({
      action: "continue",
      route: "outside",
    });
  });

  it("a buttonless enter with no leave before it ends nothing", () => {
    expect(orbDragStep({ observation: { kind: "enter", primaryHeld: false }, route: "inside" })).toEqual({
      action: "continue",
      route: "inside",
    });
  });
});

describe("a whole drag, event by event", () => {
  it("the re-fit's loss and its synthetic move, then held moves, carry the drag on to its release", () => {
    expect(
      walk({
        events: [
          { connected: true, kind: "capture-lost" },
          { at: REST, captured: false, kind: "move", primaryHeld: false },
          { at: REST, captured: true, kind: "move", primaryHeld: true },
          { at: REST, captured: true, kind: "move", primaryHeld: true },
        ],
      }),
    ).toEqual({ actions: ["recapture", "continue", "continue", "continue"], route: "inside" });
  });

  it("a recapture that did not take is taken again by the next held move", () => {
    expect(
      walk({
        events: [
          { connected: true, kind: "capture-lost" },
          { at: REST, captured: false, kind: "move", primaryHeld: true },
          { at: REST, captured: true, kind: "move", primaryHeld: true },
        ],
      }),
    ).toEqual({ actions: ["recapture", "recapture", "continue"], route: "inside" });
  });

  it("out past the edge and back held carries on", () => {
    expect(
      walk({
        events: [
          { connected: true, kind: "capture-lost" },
          { kind: "leave" },
          { kind: "enter", primaryHeld: true },
          { at: REST, captured: false, kind: "move", primaryHeld: true },
        ],
      }),
    ).toEqual({ actions: ["recapture", "continue", "continue", "recapture"], route: "inside" });
  });

  it("out past the edge, let go there, and back with the button up is abandoned once it moves: the owner's case", () => {
    expect(
      walk({
        events: [
          { connected: true, kind: "capture-lost" },
          { kind: "leave" },
          { kind: "enter", primaryHeld: false },
          { at: REST, captured: false, kind: "move", primaryHeld: false },
          { at: MOVED, captured: false, kind: "move", primaryHeld: false },
          { at: REST, captured: false, kind: "move", primaryHeld: false },
        ],
      }),
    ).toEqual({
      actions: ["recapture", "continue", "continue", "continue", "abandon"],
      route: { at: REST, kind: "returned-buttonless-moved" },
    });
  });

  it("a leave, the re-fit's buttonless enter and its one stale buttonless move, then held moves, never end a held drag", () => {
    // The r3 reviewer's counterexample: the owner holds the button throughout and lets go only at the pointerup.
    expect(
      walk({
        events: [
          { kind: "leave" },
          { kind: "enter", primaryHeld: false },
          { at: REST, captured: false, kind: "move", primaryHeld: false },
          { at: MOVED, captured: false, kind: "move", primaryHeld: true },
          { at: MOVED, captured: true, kind: "move", primaryHeld: true },
        ],
      }),
    ).toEqual({ actions: ["continue", "continue", "continue", "recapture", "continue"], route: "inside" });
  });

  it("stale moves shifted in the window's reading by one re-fit, then the screen's by the next, never end a held drag", () => {
    // The pass-four reviewer's counterexample, at its exact coordinates: the owner holds the button throughout.
    expect(
      walk({
        events: [
          { kind: "leave" },
          { kind: "enter", primaryHeld: false },
          {
            at: { client: { x: 400, y: 300 }, screen: { x: 1400, y: 900 } },
            captured: false,
            kind: "move",
            primaryHeld: false,
          },
          { connected: true, kind: "capture-lost" },
          {
            at: { client: { x: 380, y: 260 }, screen: { x: 1400, y: 900 } },
            captured: false,
            kind: "move",
            primaryHeld: false,
          },
          { connected: true, kind: "capture-lost" },
          {
            at: { client: { x: 380, y: 260 }, screen: { x: 1380, y: 860 } },
            captured: false,
            kind: "move",
            primaryHeld: false,
          },
        ],
      }),
    ).toEqual({
      actions: ["continue", "continue", "continue", "recapture", "continue", "recapture", "continue"],
      route: { at: { client: { x: 380, y: 260 }, screen: { x: 1380, y: 860 } }, kind: "returned-buttonless-moved" },
    });
  });

  it("a second leave and buttonless return between two buttonless moves at different points still abandons", () => {
    // The pass-four reviewer's outside-release counterexample, at its exact coordinates.
    expect(
      walk({
        events: [
          { kind: "leave" },
          { kind: "enter", primaryHeld: false },
          {
            at: { client: { x: 400, y: 300 }, screen: { x: 1400, y: 900 } },
            captured: false,
            kind: "move",
            primaryHeld: false,
          },
          { kind: "leave" },
          { kind: "enter", primaryHeld: false },
          {
            at: { client: { x: 412, y: 296 }, screen: { x: 1412, y: 896 } },
            captured: false,
            kind: "move",
            primaryHeld: false,
          },
        ],
      }),
    ).toEqual({
      actions: ["continue", "continue", "continue", "continue", "continue", "abandon"],
      route: { at: { client: { x: 400, y: 300 }, screen: { x: 1400, y: 900 } }, kind: "returned-buttonless-moved" },
    });
  });

  it("the re-fit's stale buttonless move heard again, at the same point, still ends nothing", () => {
    expect(
      walk({
        events: [
          { kind: "leave" },
          { kind: "enter", primaryHeld: false },
          { at: REST, captured: false, kind: "move", primaryHeld: false },
          { at: REST, captured: false, kind: "move", primaryHeld: false },
        ],
      }),
    ).toEqual({
      actions: ["continue", "continue", "continue", "continue"],
      route: { at: REST, kind: "returned-buttonless-moved" },
    });
  });

  it("the re-fit's own boundary events, as the installed shell sent them, carry a held drag on", () => {
    // Recorded by the desktop e2e's orb-drag step on every leg of an earlier version of this change: the loss, a
    // buttonless leave and enter, a buttonless leave, then a held enter and held moves.
    expect(
      walk({
        events: [
          { connected: true, kind: "capture-lost" },
          { kind: "leave" },
          { kind: "enter", primaryHeld: false },
          { kind: "leave" },
          { kind: "enter", primaryHeld: true },
          { at: REST, captured: false, kind: "move", primaryHeld: true },
          { at: REST, captured: true, kind: "move", primaryHeld: true },
        ],
      }),
    ).toEqual({
      actions: ["recapture", "continue", "continue", "continue", "continue", "recapture", "continue"],
      route: "inside",
    });
  });

  it("a second buttonless leave and enter mid-drag, then a held move, carries the drag on", () => {
    // Recorded on the back and let-go-outside legs, after the re-fit's own pair: no held enter, straight to a held move.
    expect(
      walk({
        events: [
          { kind: "leave" },
          { kind: "enter", primaryHeld: false },
          { at: REST, captured: false, kind: "move", primaryHeld: true },
        ],
      }),
    ).toEqual({ actions: ["continue", "continue", "recapture"], route: "inside" });
  });

  it("out past the edge and back held, its release preceded by a buttonless enter, is never abandoned before the release", () => {
    // Recorded on the out-and-back leg: a held leave, a buttonless enter, then the `pointerup` that `onUp` ends.
    expect(
      walk({
        events: [
          { connected: true, kind: "capture-lost" },
          { kind: "leave" },
          { kind: "enter", primaryHeld: true },
          { at: REST, captured: true, kind: "move", primaryHeld: true },
          { kind: "leave" },
          { kind: "enter", primaryHeld: false },
        ],
      }),
    ).toEqual({
      actions: ["recapture", "continue", "continue", "continue", "continue", "continue"],
      route: "returned-buttonless",
    });
  });

  it("a leave into the strip before the re-fit's synthetic move lands still carries a held drag on", () => {
    expect(
      walk({
        events: [
          { kind: "leave" },
          { connected: true, kind: "capture-lost" },
          { at: REST, captured: false, kind: "move", primaryHeld: false },
          { kind: "enter", primaryHeld: true },
          { at: REST, captured: true, kind: "move", primaryHeld: true },
        ],
      }),
    ).toEqual({ actions: ["continue", "recapture", "continue", "continue", "continue"], route: "inside" });
  });
});
