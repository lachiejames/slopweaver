/**
 * The one turn carried from a call being rolled over to the successor the page mints next (`./talkPlanCarry.ts` says
 * why). One slot, not a map: the owner has one voice call at a time (`./talkArbiter.ts`), and the successor is minted by
 * a separate route, so the carry waits here between the old call's claim and the new call's open.
 *
 * Only a rollover or a reconnect of the owner's own call takes it: a reconnect is a successor that failed to open
 * coming back, the same conversation. The owner's own press clears it, since they started over. It expires after
 * {@link CARRY_TTL_MS}, so a claim whose rollover never went ahead cannot surface in a call long after.
 *
 * It hangs off `globalThis` under a symbol for the reason `./talkCallRegistry.ts` gives: the routes are separate
 * modules a dev server may load more than once.
 */
import type { CallOpenMode } from "./callRollover";
import { OFFER_ANSWER_BOUND_MS } from "./talkOffer";
import type { CarriedTurn } from "./talkPlanCarry";

/** A turn waiting for the successor, and when and from where it was carried. */
export interface CarrySlot {
  readonly carried: CarriedTurn;
  readonly fromCallId: string;
  readonly atMs: number;
}

/**
 * How long a carry waits for its successor: the longest a mint can take to answer, plus that again for the page to
 * release the old call and send it. A successor slower than that has failed and reconnected at least once already.
 */
export const CARRY_TTL_MS = 2 * OFFER_ANSWER_BOUND_MS;

/**
 * Whether a held carry is still the successor's to take.
 *
 * @param slot the carry held, if any
 * @param mode why the page is opening the call being minted
 * @param nowMs the server's clock now, on the clock `atMs` was stamped on
 * @returns the carry when it is this mint's, else `undefined`
 */
export function carryFor({
  slot,
  mode,
  nowMs,
}: {
  slot: CarrySlot | undefined;
  mode: CallOpenMode;
  nowMs: number;
}): CarrySlot | undefined {
  if (slot === undefined || mode === "fresh" || nowMs - slot.atMs > CARRY_TTL_MS) {
    return undefined;
  }
  return slot;
}

const KEY = Symbol.for("slopweaver.talk.carrySlot");

/** The process-global holder. */
function holder(): { slot: CarrySlot | undefined } {
  const global = globalThis as typeof globalThis & { [KEY]?: { slot: CarrySlot | undefined } };
  let found = global[KEY];
  if (found === undefined) {
    found = { slot: undefined };
    global[KEY] = found;
  }
  return found;
}

/**
 * Hold a carried turn for the next successor, replacing any carry already held.
 *
 * @param slot the turn, the call it came from, and when
 */
export function holdCarry({ slot }: { slot: CarrySlot }): void {
  holder().slot = slot;
}

/**
 * The carry a mint of `mode` would take now, left in place: the mint composes first and takes it only once its call
 * opened, so a successor that fails leaves it for the reconnect.
 *
 * @param mode why the page is opening the call
 * @param nowMs the server's clock now
 * @returns the carry when it is this mint's
 */
export function peekCarry({ mode, nowMs }: { mode: CallOpenMode; nowMs: number }): CarrySlot | undefined {
  const found = carryFor({ mode, nowMs, slot: holder().slot });
  if (found === undefined) {
    holder().slot = undefined;
  }
  return found;
}

/**
 * Take the carry a mint peeked, once: a second take, or one after another claim replaced it, finds nothing.
 *
 * @param peeked the carry the mint peeked before it composed
 * @returns the carry, or `undefined` when it is no longer held
 */
export function takeCarry({ peeked }: { peeked: CarrySlot }): CarrySlot | undefined {
  const held = holder().slot;
  if (held !== peeked) {
    return undefined;
  }
  holder().slot = undefined;
  return held;
}
