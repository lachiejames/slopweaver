/**
 * The `orb-drag` step's hand on the test instance: where the voice window and its orb are on the screen, and a press,
 * a drag and a release dispatched into the page. Every move goes into the instance's page, never the Mac's cursor, and
 * is aimed in SCREEN points and turned into the window's client pixels at each move, because the shell grows the
 * window under the drag exactly as it would under the owner's hand. Shared by the step (`./e2eOrbDrag.ts`) and its legs
 * past the window's edge (`./e2eOrbDragEdge.ts`).
 */
import type { ElectronApplication, Page } from "playwright-core";

import type { E2eScreenPoint } from "../../../desktop/e2eOrbDrag.js";
import { VOICE_ORB_BUTTON } from "../../../desktop/e2ePlan.js";
import { pause } from "./e2ePage.js";

/** How many moves one leg of the drag takes, and how long the walk leaves between them: about a 60Hz mouse. */
const MOVES_PER_LEG = 45;
const MOVE_GAP_MS = 16;

/** How long a held or let-go orb is left before it is read, so the shell's re-fit and its origin word have landed. */
export const SETTLE_MS = 900;

/** The voice window's place on the screen, and the work area it sits over. */
export interface WindowGeometry {
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly zoom: number;
  readonly workArea: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

/**
 * Where the voice window is now, its zoom, and the work area of the display it is on.
 *
 * @param app the instance
 * @param voice the voice window's page
 * @returns the geometry
 */
export async function geometryOf({ app, voice }: { app: ElectronApplication; voice: Page }): Promise<WindowGeometry> {
  const window = await app.browserWindow(voice);
  const { bounds, zoom } = await window.evaluate((shown) => ({
    bounds: shown.getBounds(),
    zoom: shown.webContents.getZoomFactor(),
  }));
  const workArea = await app.evaluate(({ screen }, on) => screen.getDisplayMatching(on).workArea, bounds);
  return { bounds, workArea, zoom };
}

/**
 * The window's bounds as the move record writes them.
 *
 * @param geometry the window
 * @returns `<x>,<y>,<width>,<height>`
 */
export function boundsKey({ geometry }: { geometry: WindowGeometry }): string {
  const { x, y, width, height } = geometry.bounds;
  return `${String(x)},${String(y)},${String(width)},${String(height)}`;
}

/**
 * The orb's centre in the window's client pixels.
 *
 * @param voice the voice window's page
 * @returns the centre, or `undefined` when no orb is drawn
 */
async function orbClientCentre({ voice }: { voice: Page }): Promise<E2eScreenPoint | undefined> {
  return voice.evaluate((selector) => {
    const orb = document.querySelector(selector);
    if (orb === null) {
      return undefined;
    }
    const box = orb.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }, VOICE_ORB_BUTTON);
}

/**
 * A client point as a screen point, through the window's place and zoom.
 *
 * @param point the client point
 * @param geometry the window
 * @returns the screen point
 */
export function toScreen({ point, geometry }: { point: E2eScreenPoint; geometry: WindowGeometry }): E2eScreenPoint {
  return { x: geometry.bounds.x + point.x * geometry.zoom, y: geometry.bounds.y + point.y * geometry.zoom };
}

/**
 * A screen point as a client point of the window as it is now.
 *
 * @param point the screen point
 * @param geometry the window
 * @returns the client point
 */
export function toClient({ point, geometry }: { point: E2eScreenPoint; geometry: WindowGeometry }): E2eScreenPoint {
  return { x: (point.x - geometry.bounds.x) / geometry.zoom, y: (point.y - geometry.bounds.y) / geometry.zoom };
}

/**
 * The orb's centre on the screen.
 *
 * @param app the instance
 * @param voice the voice window's page
 * @returns the centre, or `undefined` when no orb is drawn
 */
export async function orbScreenCentre({
  app,
  voice,
}: {
  app: ElectronApplication;
  voice: Page;
}): Promise<E2eScreenPoint | undefined> {
  const geometry = await geometryOf({ app, voice });
  const client = await orbClientCentre({ voice });
  if (client === undefined) {
    return undefined;
  }
  return toScreen({ geometry, point: client });
}

/**
 * Drag the pointer from one screen point to another in even moves, each re-aimed through the window as it is then.
 *
 * @param app the instance
 * @param voice the voice window's page
 * @param from where the press is
 * @param to where the drag ends
 * @returns the window's bounds read at every move, as `<x>,<y>,<width>,<height>`
 */
export async function dragAlong({
  app,
  voice,
  from,
  to,
}: {
  app: ElectronApplication;
  voice: Page;
  from: E2eScreenPoint;
  to: E2eScreenPoint;
}): Promise<readonly string[]> {
  const bounds: string[] = [];
  for (let step = 1; step <= MOVES_PER_LEG; step += 1) {
    const geometry = await geometryOf({ app, voice });
    bounds.push(boundsKey({ geometry }));
    const along = step / MOVES_PER_LEG;
    const aim = { x: from.x + (to.x - from.x) * along, y: from.y + (to.y - from.y) * along };
    const client = toClient({ geometry, point: aim });
    await voice.mouse.move(client.x, client.y);
    await pause({ ms: MOVE_GAP_MS });
  }
  return bounds;
}

/**
 * Press the pointer at a screen point on the voice window.
 *
 * @param app the instance
 * @param voice the voice window's page
 * @param at the screen point
 */
export async function pressAt({
  app,
  voice,
  at,
}: {
  app: ElectronApplication;
  voice: Page;
  at: E2eScreenPoint;
}): Promise<void> {
  const client = toClient({ geometry: await geometryOf({ app, voice }), point: at });
  await voice.mouse.move(client.x, client.y);
  await voice.mouse.down();
}

/**
 * Run one press-and-drag with the pointer let go however it ends, so a throw mid-hold (a photograph that cannot be
 * written, a page gone) never leaves the instance's pointer held down.
 *
 * @param hold presses the orb and drags it; whatever it answers is answered once the pointer is up
 * @param voice the voice page whose pointer is let go
 * @returns what `hold` answered
 */
export async function whileHeld<T>({ hold, voice }: { hold: () => Promise<T>; voice: Page }): Promise<T> {
  try {
    return await hold();
  } finally {
    await voice.mouse.up();
  }
}
