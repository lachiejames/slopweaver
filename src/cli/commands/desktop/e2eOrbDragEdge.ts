/**
 * The `orb-drag` step's two legs past the voice window's edge, and the record of what the page heard on every leg:
 * each pointer and page-boundary event, with whether the orb held the drag's pointer once the page's own handlers had
 * run. They measure the two platform facts the fix in `site/lib/orbDragEnd.ts` rests on — whether the orb takes its
 * capture back after the shell's re-fit drops it, so a release past the window's edge reaches the page, and whether a
 * held drag that leaves and comes back hears an entry or move with the button up. A move dispatched into the page
 * reaches the renderer whatever the Mac does with a real release past the window, so these legs prove the page's half
 * only. What must hold is the pure half's `orbEdgeBreaks` (`../../../desktop/e2eOrbDrag.ts`).
 */
import type { ElectronApplication, Page } from "playwright-core";

import type { E2eOrbEdgeEvent, E2eOrbEdgeSeen, E2eScreenPoint } from "../../../desktop/e2eOrbDrag.js";
import { VOICE_ORB_BUTTON } from "../../../desktop/e2ePlan.js";
import {
  boundsKey,
  dragAlong,
  geometryOf,
  orbScreenCentre,
  pressAt,
  SETTLE_MS,
  type WindowGeometry,
  whileHeld,
} from "./e2eOrbPointer.js";
import { pause } from "./e2ePage.js";

/** The events the edge record listens for: the drag's pointer on the window, and the page's own boundary on the document. */
const POINTER_TYPES = [
  "pointerdown",
  "pointermove",
  "pointerup",
  "pointercancel",
  "lostpointercapture",
  "gotpointercapture",
];
const BOUNDARY_TYPES = ["mouseenter", "mouseleave"];

/** How far past the drag window's left edge the edge legs take the pointer, screen points: into the shell's strip. */
const PAST_EDGE = 12;

/** How far the let-go-outside leg drags the orb down first, screen points, so the drag crosses and the window re-fits. */
const CROSS_FIRST = 40;

/**
 * The screen point just past the drag window's left edge, into the shell's strip, at a given height.
 *
 * @param geometry the window as it is now
 * @param y the height to aim at, screen points
 * @returns the point the edge legs take the pointer to
 */
export function pastTheLeftEdge({ geometry, y }: { geometry: WindowGeometry; y: number }): E2eScreenPoint {
  return { x: geometry.bounds.x - PAST_EDGE, y };
}

/**
 * Start recording every pointer and page-boundary event the voice page hears, with the leg under way and whether the
 * orb held the drag's pointer once the page's own handlers had run, so a recapture after the shell's re-fit shows.
 *
 * @param voice the voice window's page
 */
export async function startEdgeRecord({ voice }: { voice: Page }): Promise<void> {
  await voice.evaluate(
    ({ boundary, pointer, selector }) => {
      const record = {
        events: [] as { buttons: number; captured: boolean; leg: string; type: string }[],
        leg: "up-and-hold",
        pointerId: -1,
      };
      const note = (event: Event): void => {
        if (event instanceof PointerEvent && event.type === "pointerdown") {
          record.pointerId = event.pointerId;
        }
        const entry = {
          buttons: event instanceof MouseEvent ? event.buttons : -1,
          captured: false,
          leg: record.leg,
          type: event.type,
        };
        record.events.push(entry);
        // Read once this event's own handlers, the orb's recapture among them, have run.
        setTimeout(() => {
          const orb = document.querySelector(selector);
          entry.captured = orb !== null && record.pointerId !== -1 && orb.hasPointerCapture(record.pointerId);
        }, 0);
      };
      for (const type of pointer) {
        window.addEventListener(type, note, true);
      }
      for (const type of boundary) {
        document.addEventListener(type, note);
      }
      Object.assign(globalThis, { slopweaverOrbEdgeRecord: record });
    },
    { boundary: BOUNDARY_TYPES, pointer: POINTER_TYPES, selector: VOICE_ORB_BUTTON },
  );
}

/**
 * Name the leg the edge record files the next events under.
 *
 * @param voice the voice window's page
 * @param leg the leg about to run
 */
export async function markEdgeLeg({ voice, leg }: { voice: Page; leg: string }): Promise<void> {
  await voice.evaluate((name) => {
    const record: unknown = Reflect.get(globalThis, "slopweaverOrbEdgeRecord");
    if (typeof record !== "object" || record === null) {
      throw new Error("the drag's edge record was never started on the voice page");
    }
    Reflect.set(record, "leg", name);
  }, leg);
}

/**
 * Read the edge record back.
 *
 * @param voice the voice window's page
 * @returns every event the page heard, in order
 */
async function readEdgeRecord({ voice }: { voice: Page }): Promise<readonly E2eOrbEdgeEvent[]> {
  return voice.evaluate(() => {
    const record: unknown = Reflect.get(globalThis, "slopweaverOrbEdgeRecord");
    if (typeof record !== "object" || record === null) {
      throw new Error("the drag's edge record was never started on the voice page");
    }
    const events: unknown = Reflect.get(record, "events");
    if (!Array.isArray(events)) {
      throw new Error("the drag's edge record on the voice page carries no events");
    }
    return events.filter(
      (event): event is E2eOrbEdgeEvent =>
        typeof event === "object" &&
        event !== null &&
        typeof Reflect.get(event, "leg") === "string" &&
        typeof Reflect.get(event, "type") === "string" &&
        typeof Reflect.get(event, "buttons") === "number" &&
        typeof Reflect.get(event, "captured") === "boolean",
    );
  });
}

/**
 * The two legs past the window's edge. Out and back: press the orb, drag it to the middle of the work area, on past
 * the drag window's left edge into the shell's strip, hold it there while the re-fit settles, bring it back to the
 * middle, and read where it is drawn before letting go. Let go outside: press it again, drag it down so the drag
 * crosses, out past the same edge, let go there, and read whether the window gave up the drag's bounds, which it does
 * only once the drag ends.
 *
 * @param app the instance
 * @param voice the voice window's page
 * @param from where the orb rests before the first of the two legs, screen points
 * @returns what both legs showed, the page's events included, or `undefined` when no orb was drawn to press
 */
export async function dragPastTheEdge({
  app,
  voice,
  from,
}: {
  app: ElectronApplication;
  voice: Page;
  from: E2eScreenPoint;
}): Promise<E2eOrbEdgeSeen | undefined> {
  const { workArea } = await geometryOf({ app, voice });
  const middle = { x: workArea.x + workArea.width / 2, y: workArea.y + workArea.height / 2 };
  await markEdgeLeg({ leg: "out-and-back", voice });
  const outAndBackHeldAt = await whileHeld({
    hold: async () => {
      await pressAt({ app, at: from, voice });
      await dragAlong({ app, from, to: middle, voice });
      const outside = pastTheLeftEdge({ geometry: await geometryOf({ app, voice }), y: middle.y });
      await dragAlong({ app, from: middle, to: outside, voice });
      await pause({ ms: SETTLE_MS });
      await dragAlong({ app, from: outside, to: middle, voice });
      await pause({ ms: SETTLE_MS });
      return orbScreenCentre({ app, voice });
    },
    voice,
  });
  await pause({ ms: SETTLE_MS });
  const restsAt = await orbScreenCentre({ app, voice });
  if (outAndBackHeldAt === undefined || restsAt === undefined) {
    return undefined;
  }
  await markEdgeLeg({ leg: "let-go-outside", voice });
  const below = { x: restsAt.x, y: restsAt.y + CROSS_FIRST };
  const restKey = boundsKey({ geometry: await geometryOf({ app, voice }) });
  // The drag's bounds are read only once the crossing has moved the window off its resting bounds, and again just
  // before the release, so a drag dropped on the way out reads as dropped rather than as one the release ended.
  const { fittedKey, heldKey } = await whileHeld({
    hold: async () => {
      await pressAt({ app, at: restsAt, voice });
      await dragAlong({ app, from: restsAt, to: below, voice });
      const fitted = await geometryOf({ app, voice });
      await dragAlong({ app, from: below, to: pastTheLeftEdge({ geometry: fitted, y: below.y }), voice });
      return {
        fittedKey: boundsKey({ geometry: fitted }),
        heldKey: boundsKey({ geometry: await geometryOf({ app, voice }) }),
      };
    },
    voice,
  });
  await pause({ ms: SETTLE_MS });
  const after = boundsKey({ geometry: await geometryOf({ app, voice }) });
  const crossed = fittedKey !== restKey;
  return {
    events: await readEdgeRecord({ voice }),
    letGoOutsideCrossed: crossed,
    letGoOutsideHeldToRelease: crossed && heldKey === fittedKey,
    letGoOutsideStillFitted: crossed && after === fittedKey,
    outAndBackAimedAt: middle,
    outAndBackHeldAt,
  };
}
