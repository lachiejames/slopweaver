/**
 * The `orb-drag` step of `slopweaver desktop e2e`, its effectful half: on the real test instance, open the voice's card,
 * drag its orb to the top left of the work area, hold it there,
 * let go, then drag it back past the bottom-right corner and let go again, then take it past the window's edge and
 * back while held and let it go out there (`./e2eOrbDragEdge.ts`). Every move is dispatched into the page, so the
 * owner's own cursor never moves (`./e2eOrbPointer.ts`). What must hold is the pure half's
 * (`../../../desktop/e2eOrbDrag.ts`). Its photographs sit beside the step's: held in the top left, and let go there;
 * what the page heard on every leg, and its reading, is `-edge.json` beside them.
 */
import type { ElectronApplication, Page } from "playwright-core";

import { type E2eStepBlock, E2eStepBlocks } from "../../../desktop/e2eErrors.js";
import {
  type E2eOrbEdgeSeen,
  type E2eScreenPoint,
  orbDragBreaks,
  orbEdgeBreaks,
  orbEdgeReading,
} from "../../../desktop/e2eOrbDrag.js";
import { VOICE_MESSAGE, VOICE_PATH } from "../../../desktop/e2ePlan.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { writeFileAtomic, writeFileAtomicBytes } from "../../../lib/writeAtomic.js";
import { captureVoiceContents } from "./e2eCallView.js";
import { openVoiceCard } from "./e2eControlsCheck.js";
import { dragPastTheEdge, markEdgeLeg, startEdgeRecord } from "./e2eOrbDragEdge.js";
import { dragAlong, geometryOf, orbScreenCentre, pressAt, SETTLE_MS, whileHeld } from "./e2eOrbPointer.js";
import { pause, photograph, SETTLE_CAP_MS, waitForPage } from "./e2ePage.js";
import { acted, type E2eActed } from "./e2eQueueCard.js";

/** How far in from the work area's top-left corner the drag holds the orb, screen points. */
const TOP_LEFT_INSET = 110;

/** How far past the work area's bottom-right corner the drag back aims, screen points: the orb stops at its rest. */
const PAST_CORNER = 400;

/** The page's key for the orb's kept place (`site/lib/messengerPlace.ts` `MESSENGER_PLACE_KEY`). */
const PLACE_KEY = "slopweaver.messenger-place";

/**
 * The path of a file the step writes beside its photograph.
 *
 * @param shot the step's photograph, a `.png`
 * @param suffix what replaces its `.png`, as `-edge.json`
 * @returns the sibling path
 */
export function besideShot({ shot, suffix }: { shot: string; suffix: string }): string {
  return shot.replace(/\.png$/u, suffix);
}

/**
 * Start recording every animation frame's start and the widget's drawn size at it.
 *
 * @param voice the voice window's page
 */
async function startFrameRecord({ voice }: { voice: Page }): Promise<void> {
  await voice.evaluate(() => {
    const widget = document.querySelector('aside[aria-label="voice"]');
    const record = { frames: [] as number[], on: true, sizes: [] as string[] };
    const tick = (time: number): void => {
      if (!record.on) {
        return;
      }
      record.frames.push(time);
      const box = widget?.getBoundingClientRect();
      record.sizes.push(
        box === undefined ? "none" : `${String(Math.round(box.width))}x${String(Math.round(box.height))}`,
      );
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    Object.assign(globalThis, { slopweaverOrbDragRecord: record });
  });
}

/**
 * Stop the frame record and read it back.
 *
 * @param voice the voice window's page
 * @returns every frame's start and the widget's size at each
 */
async function stopFrameRecord({
  voice,
}: {
  voice: Page;
}): Promise<{ readonly frames: readonly number[]; readonly sizes: readonly string[] }> {
  return voice.evaluate(() => {
    const record: unknown = Reflect.get(globalThis, "slopweaverOrbDragRecord");
    if (typeof record !== "object" || record === null) {
      throw new Error("the drag's frame record was never started on the voice page");
    }
    Reflect.set(record, "on", false);
    const frames: unknown = Reflect.get(record, "frames");
    const sizes: unknown = Reflect.get(record, "sizes");
    if (!Array.isArray(frames) || !Array.isArray(sizes)) {
      throw new Error("the drag's frame record on the voice page carries no frames or sizes");
    }
    return {
      frames: frames.filter((time): time is number => typeof time === "number"),
      sizes: sizes.filter((size): size is string => typeof size === "string"),
    };
  });
}

/**
 * How many of the widget's parts besides the orb's wrapper are drawn, visible, with a box of their own.
 *
 * @param voice the voice window's page
 * @returns the count
 */
async function visibleBesideOrb({ voice }: { voice: Page }): Promise<number> {
  return voice.evaluate(() => {
    const widget = document.querySelector('aside[aria-label="voice"]');
    if (widget === null) {
      return 0;
    }
    const parts = [...widget.children].slice(0, -1);
    return parts.filter((part) => {
      const box = part.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(part).visibility === "visible";
    }).length;
  });
}

/**
 * Photograph the voice window as the shell draws it. A page screenshot taken while the pointer is held came out blank
 * white on the installed app, so the main process captures the contents instead, as the call leg does;
 * only when that capture finds no one voice contents does the page photograph itself.
 *
 * @param app the instance
 * @param path where the PNG goes
 * @param voice the voice page, photographed directly only when the shell's capture found nothing
 */
async function photographFromShell({
  app,
  path,
  voice,
}: {
  app: ElectronApplication;
  path: string;
  voice: Page;
}): Promise<void> {
  const png = await captureVoiceContents({ app });
  if (png === undefined) {
    await photograph({ page: voice, path });
    return;
  }
  writeFileAtomicBytes({ bytes: Buffer.from(png, "base64"), path });
}

/**
 * The drag's first leg: record every frame, press the orb where it rests, drag it up to the top left and hold it
 * there, and read what the hold shows before the pointer is let go.
 *
 * @param app the instance
 * @param voice the voice window's page
 * @param from where the orb rests, screen points
 * @param to where the drag holds it
 * @param shot the step's photograph, beside which the held photograph goes
 * @returns where the orb was held, the frames recorded on the way, the parts drawn beside it and the window's bounds
 */
async function dragUpAndHold({
  app,
  voice,
  from,
  to,
  shot,
}: {
  app: ElectronApplication;
  voice: Page;
  from: E2eScreenPoint;
  to: E2eScreenPoint;
  shot: string;
}): Promise<{
  readonly heldAt: E2eScreenPoint | undefined;
  readonly recorded: { readonly frames: readonly number[]; readonly sizes: readonly string[] };
  readonly visibleWhileHeld: number;
  readonly windowBounds: readonly string[];
}> {
  await startFrameRecord({ voice });
  return whileHeld({
    hold: async () => {
      await pressAt({ app, at: from, voice });
      const bounds = await dragAlong({ app, from, to, voice });
      const frames = await stopFrameRecord({ voice });
      await pause({ ms: SETTLE_MS });
      const visible = await visibleBesideOrb({ voice });
      await photographFromShell({ app, path: besideShot({ shot, suffix: "-held-top-left.png" }), voice });
      const at = await orbScreenCentre({ app, voice });
      return { heldAt: at, recorded: frames, visibleWhileHeld: visible, windowBounds: bounds };
    },
    voice,
  });
}

/**
 * The drag's second leg: press the orb where it was let go, drag it past the bottom-right corner, let go, and read
 * where it came to rest.
 *
 * @param app the instance
 * @param voice the voice window's page
 * @param from where the orb was let go, screen points
 * @param to the point past the corner the drag aims at
 * @returns where the orb rests once the release settled, or `undefined` when no orb is drawn
 */
async function dragBack({
  app,
  voice,
  from,
  to,
}: {
  app: ElectronApplication;
  voice: Page;
  from: E2eScreenPoint;
  to: E2eScreenPoint;
}): Promise<E2eScreenPoint | undefined> {
  await whileHeld({
    hold: async () => {
      await pressAt({ app, at: from, voice });
      await dragAlong({ app, from, to, voice });
    },
    voice,
  });
  await pause({ ms: SETTLE_MS });
  return orbScreenCentre({ app, voice });
}

/**
 * Open the voice window's card and read where the orb rests before any drag.
 *
 * @param app the instance
 * @returns the voice page and the orb's resting centre in screen points, or why the step cannot start
 */
async function openVoiceAtRest({
  app,
}: {
  app: ElectronApplication;
}): Promise<Result<{ readonly restAt: E2eScreenPoint; readonly voice: Page }, E2eStepBlock>> {
  const shown = await waitForPage({ app, capMs: SETTLE_CAP_MS, path: VOICE_PATH });
  if (shown === undefined) {
    return err(E2eStepBlocks.pageNeverShown({ after: "the app opened its voice window", path: VOICE_PATH }));
  }
  const voice = await openVoiceCard({ page: shown });
  await voice.locator(VOICE_MESSAGE).first().waitFor({ timeout: SETTLE_CAP_MS });
  await pause({ ms: SETTLE_MS });
  const restAt = await orbScreenCentre({ app, voice });
  if (restAt === undefined) {
    return err(E2eStepBlocks.noOrb());
  }
  return ok({ restAt, voice });
}

/**
 * Write what the page heard at its edge, with its reading, beside the step's photograph as `-edge.json`.
 *
 * @param edge every pointer and page-boundary event the voice page heard across the edge legs
 * @param shot the step's photograph, beside which the reading goes
 */
function writeEdgeReading({ edge, shot }: { edge: E2eOrbEdgeSeen; shot: string }): void {
  writeFileAtomic({
    contents: `${JSON.stringify({ reading: orbEdgeReading({ events: edge.events }), seen: edge }, null, 2)}\n`,
    path: besideShot({ shot, suffix: "-edge.json" }),
  });
}

/**
 * Take the step: open the card, drag the orb up to the top left and hold it, let go, drag it back into the corner, take
 * it past the window's edge and back, let it go past the edge, and judge all of it. What the page heard on the way is
 * written beside the step's photograph as `-edge.json`.
 *
 * @param app the instance
 * @param shot the step's photograph, beside which the held and let-go photographs go
 * @returns the voice page to photograph, or every way the drag broke
 */
export async function proveOrbDrag({
  app,
  shot,
}: {
  app: ElectronApplication;
  shot: string;
}): Promise<Result<E2eActed, E2eStepBlock>> {
  const opened = await openVoiceAtRest({ app });
  if (opened.isErr()) {
    return err(opened.error);
  }
  const { restAt, voice } = opened.value;
  const { workArea } = await geometryOf({ app, voice });
  const topLeft = { x: workArea.x + TOP_LEFT_INSET, y: workArea.y + TOP_LEFT_INSET };
  await startEdgeRecord({ voice });
  const { heldAt, recorded, visibleWhileHeld, windowBounds } = await dragUpAndHold({
    app,
    from: restAt,
    shot,
    to: topLeft,
    voice,
  });
  await pause({ ms: SETTLE_MS });
  const releasedAt = await orbScreenCentre({ app, voice });
  await photographFromShell({ app, path: besideShot({ shot, suffix: "-let-go-top-left.png" }), voice });
  if (heldAt === undefined || releasedAt === undefined) {
    return err(E2eStepBlocks.noOrb());
  }
  const corner = { x: workArea.x + workArea.width + PAST_CORNER, y: workArea.y + workArea.height + PAST_CORNER };
  await markEdgeLeg({ leg: "back", voice });
  const backAt = await dragBack({ app, from: releasedAt, to: corner, voice });
  if (backAt === undefined) {
    return err(E2eStepBlocks.noOrb());
  }
  const keptBack = await voice.evaluate((key) => window.localStorage.getItem(key), PLACE_KEY);
  const edge = await dragPastTheEdge({ app, from: backAt, voice });
  if (edge === undefined) {
    return err(E2eStepBlocks.noOrb());
  }
  writeEdgeReading({ edge, shot });
  const dragBreaks = orbDragBreaks({
    seen: {
      backAt,
      frameTimes: recorded.frames,
      heldAt,
      keptBack,
      releasedAt,
      restAt,
      visibleWhileHeld,
      widgetSizes: recorded.sizes,
      windowBounds,
    },
  });
  const breaks = [...dragBreaks, ...orbEdgeBreaks({ seen: edge })];
  if (breaks.length > 0) {
    return err(E2eStepBlocks.orbDragBroken({ breaks }));
  }
  return ok(acted({ page: voice }));
}
