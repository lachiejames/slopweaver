/**
 * Whether an orb drag that has lost the page's pointer capture is still the owner's, decided from the pointer events
 * the page hears after it. The shell re-fitting its window to the work area as a drag crosses can drop the capture
 * while the owner still holds the button, so that loss ends nothing and the orb asks for the pointer back. Without it
 * the page has only its held moves and boundary events, and a pointer let go outside, where no release reached the
 * page, is abandoned rather than held until the next press — but only once it is seen MOVING on the page with the
 * button up, because the re-fit itself can make the page hear a leave, an enter with the button reported up, and
 * synthetic moves at a stale point with the button reported up, all while the owner still holds it. Both paths are
 * covered by the unit tests; the desktop e2e's orb-drag step at this change saw the capture held through every drag
 * and every release heard.
 *
 * UNMEASURED, and the one assumption a held drag's safety rests on: each re-fit's synthetic move is heard, and shifts
 * the stale point in the window's reading or in the screen's, never both at once. So two buttonless moves heard one
 * after the other, with no held event between, that differ in both readings are taken for a pointer really moving
 * with the button up. Every buttonless move becomes the point the next is compared with, so shifts built up over
 * several re-fits never add up to "both". Nothing has driven a re-fit on the installed shell to check it.
 */

/** A point, CSS pixels. */
interface OrbPoint {
  readonly x: number;
  readonly y: number;
}

/** Where a move put the pointer, read twice: in the window, and on the screen. */
export interface OrbPointerAt {
  readonly client: OrbPoint;
  readonly screen: OrbPoint;
}

/**
 * Where the pointer was last heard relative to the page: `outside` from a leave until an enter or a held move;
 * `returned-buttonless` from an enter with the button reported up after a leave, until a held event or a move;
 * `returned-buttonless-moved` from a buttonless move after that return, carrying where the latest one was heard,
 * until a held event, a leave, or a buttonless move that has really moved from there; and
 * `outside-after-buttonless-move` from a leave on that route, keeping that point, so a second leave and return does
 * not forget a pointer already seen moving with the button up.
 */
export type OrbDragRoute =
  | "inside"
  | "outside"
  | "returned-buttonless"
  | { readonly kind: "returned-buttonless-moved"; readonly at: OrbPointerAt }
  | { readonly kind: "outside-after-buttonless-move"; readonly at: OrbPointerAt };

/** One pointer event a drag in flight hears that may say whether the owner still holds it. */
export type OrbDragObservation =
  /** The orb's pointer capture went: `connected` says the orb is still on the page. */
  | { readonly kind: "capture-lost"; readonly connected: boolean }
  /** The pointer left the page. */
  | { readonly kind: "leave" }
  /** The pointer came back onto the page, with or without the primary button held. */
  | { readonly kind: "enter"; readonly primaryHeld: boolean }
  /** A move of the drag's pointer; `captured` says the orb holds its capture as it arrives, `at` where it reads. */
  | { readonly kind: "move"; readonly primaryHeld: boolean; readonly captured: boolean; readonly at: OrbPointerAt };

/** What the drag does on an observation, and where the pointer is taken to be after it. */
export interface OrbDragStep {
  /**
   * `continue` changes nothing about the drag; `recapture` asks the orb to take the pointer back and carries on;
   * `abandon` ends the drag with no place kept, the way a cancel does.
   */
  readonly action: "abandon" | "continue" | "recapture";
  readonly route: OrbDragRoute;
}

/**
 * The step a drag in flight takes on one pointer event, given where the pointer was last heard.
 *
 * A capture lost while the orb is on the page is taken for the shell's re-fit, never a release (a release the page
 * heard arrives as its own `pointerup` first), so the orb asks for the pointer back; one lost because the orb went is
 * abandoned. A held move the orb has no capture for asks again. An enter with the button reported up after a
 * leave ends nothing yet: the re-fit can make the page hear exactly that pair, then a held enter and held moves,
 * while the owner still holds the button. A held enter or a held move puts the pointer back on the page. After that
 * buttonless return, the first buttonless move ends nothing either, since the re-fit synthesises one at a stale point;
 * a buttonless move read at another point than the one heard just before it, in the window AND on the screen, is the
 * pointer let go outside and now moving (the UNMEASURED assumption in this file's header). A leave keeps the point a
 * buttonless move was heard at, and a buttonless return picks it up again. A buttonless move on any other route ends
 * nothing.
 *
 * @param observation the pointer event the drag heard
 * @param route where the pointer was last heard before it
 * @returns the drag's action and the pointer's route after the event
 */
export function orbDragStep({
  observation,
  route,
}: {
  observation: OrbDragObservation;
  route: OrbDragRoute;
}): OrbDragStep {
  switch (observation.kind) {
    case "capture-lost": {
      if (!observation.connected) {
        return { action: "abandon", route };
      }
      return { action: "recapture", route };
    }
    case "leave": {
      if (typeof route === "object") {
        return { action: "continue", route: { at: route.at, kind: "outside-after-buttonless-move" } };
      }
      return { action: "continue", route: "outside" };
    }
    case "enter": {
      return enterStep({ primaryHeld: observation.primaryHeld, route });
    }
    case "move": {
      if (!observation.primaryHeld) {
        return buttonlessMoveStep({ at: observation.at, route });
      }
      return heldMoveStep({ captured: observation.captured, route });
    }
    default: {
      const unreachable: never = observation;
      return unreachable;
    }
  }
}

/**
 * The step on the pointer coming back onto the page: held, it is back on the page; with the button reported up after
 * a leave, it is a buttonless return, carrying any point a buttonless move was already heard at.
 *
 * @param primaryHeld whether the enter arrived with the primary button down
 * @param route where the pointer was last heard before it
 * @returns the drag's action and the pointer's route after the enter
 */
function enterStep({ primaryHeld, route }: { primaryHeld: boolean; route: OrbDragRoute }): OrbDragStep {
  if (primaryHeld) {
    return { action: "continue", route: "inside" };
  }
  if (route === "outside") {
    return { action: "continue", route: "returned-buttonless" };
  }
  if (typeof route === "object" && route.kind === "outside-after-buttonless-move") {
    return { action: "continue", route: { at: route.at, kind: "returned-buttonless-moved" } };
  }
  return { action: "continue", route };
}

/**
 * The step on one move of the drag's pointer with the primary button held, which puts a returned pointer back on the
 * page and clears any buttonless move heard before it.
 *
 * @param captured whether the orb held the pointer's capture as it arrived
 * @param route where the pointer was last heard before it
 * @returns the drag's action and the pointer's route after the move
 */
function heldMoveStep({ captured, route }: { captured: boolean; route: OrbDragRoute }): OrbDragStep {
  if (!captured) {
    return { action: "recapture", route: "inside" };
  }
  const outside = route === "outside" || (typeof route === "object" && route.kind === "outside-after-buttonless-move");
  if (outside) {
    return { action: "continue", route: "outside" };
  }
  return { action: "continue", route: "inside" };
}

/**
 * The step on one move of the drag's pointer with the primary button up.
 *
 * The re-fit's synthetic move repeats the last point the page knew, so it cannot tell where a pointer went. Under the
 * UNMEASURED assumption in this file's header, one re-fit shifts that stale point in the window's reading or the
 * screen's, never both, so a move read at another point in both than the buttonless move heard just before it is a
 * pointer really moving with the button up. Every buttonless move then becomes the point the next one is compared
 * with, and one heard outside the page is kept but judged only once the pointer is back.
 *
 * @param at where the move reads, in the window and on the screen
 * @param route where the pointer was last heard before it
 * @returns the drag's action and the pointer's route after the move
 */
function buttonlessMoveStep({ at, route }: { at: OrbPointerAt; route: OrbDragRoute }): OrbDragStep {
  if (route === "returned-buttonless") {
    return { action: "continue", route: { at, kind: "returned-buttonless-moved" } };
  }
  if (typeof route !== "object") {
    return { action: "continue", route };
  }
  if (route.kind === "outside-after-buttonless-move") {
    return { action: "continue", route: { at, kind: "outside-after-buttonless-move" } };
  }
  if (movedInBoth({ from: route.at, to: at })) {
    return { action: "abandon", route };
  }
  return { action: "continue", route: { at, kind: "returned-buttonless-moved" } };
}

/**
 * Whether a pointer read at `to` is at another point than at `from`, both in the window and on the screen.
 *
 * @param from where the buttonless move heard just before it read
 * @param to where this one reads
 * @returns `true` only when neither reading repeats the earlier one
 */
function movedInBoth({ from, to }: { from: OrbPointerAt; to: OrbPointerAt }): boolean {
  return !samePoint({ a: from.client, b: to.client }) && !samePoint({ a: from.screen, b: to.screen });
}

/**
 * Whether two points are the same point.
 *
 * @param a one point
 * @param b the other
 * @returns `true` when both coordinates match
 */
function samePoint({ a, b }: { a: OrbPoint; b: OrbPoint }): boolean {
  return a.x === b.x && a.y === b.y;
}
