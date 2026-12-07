/**
 * Carry a call's one running Codex turn to the successor a context rollover is about to open
 * (`site/lib/talkPlanCarry.ts` says why). The page asks only when that turn is all that holds its floor; the call
 * checks again against what it read and interrupts the turn, and only once that interrupt is confirmed with nothing
 * begun meanwhile does its exact input wait for the next rollover or reconnect mint (`site/lib/talkCarrySlot.ts`). The
 * old call never hands a carried turn's answer to its voice; a carry given up hands it back.
 *
 * The body names only the turn. Its input never crosses the page: the server read it off the thread, and the successor
 * is started with it by `/api/talk/offer`.
 */
import { NextResponse } from "next/server";

import { str } from "../../../../../../lib/bag";
import { readCallRequest } from "../../../../../../lib/talkCallRequest";
import { holdCarry } from "../../../../../../lib/talkCarrySlot";

/** Never prerendered: it changes a live call. */
export const dynamic = "force-dynamic";

/** No ISR window either. */
export const revalidate = 0;

/** The largest body taken: one turn id, with room. */
const CARRY_MAX_BYTES = 512;

/** What the page is answered: the turn carried, or why it was not. */
export type TalkCallCarryResult = { readonly carried: string } | { readonly refused: string };

/**
 * Carry the turn.
 *
 * @param request the page's ask, `{ turnId }`
 * @param context the call id
 * @returns the turn carried, or why it was not
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse<TalkCallCarryResult>> {
  const headers = { "cache-control": "no-store" };
  const { id } = await context.params;
  const read = await readCallRequest({ id, maxBytes: CARRY_MAX_BYTES, request });
  if ("refused" in read) {
    return NextResponse.json({ refused: read.refused }, { headers, status: read.status });
  }
  const turnId = str({ bag: read.body, key: "turnId" });
  if (turnId === undefined || turnId === "") {
    return NextResponse.json({ refused: "the body names no turnId" }, { headers, status: 400 });
  }
  const claimed = read.call.carryTurn({ turnId });
  if (claimed.isErr()) {
    return NextResponse.json({ refused: claimed.error.message }, { headers, status: 409 });
  }
  // Held only once the interrupt is confirmed and the turn began nothing since its claim that may not run twice: an
  // input held any earlier could reach the successor and repeat what the turn did here. The input held is the turn's
  // as it stands once stopped, so a message steered in after the claim goes too. The page holds its floor until this
  // answers.
  const stopped = await read.call.interruptCarried({ turnId: claimed.value.turnId });
  if (stopped.isErr()) {
    return NextResponse.json({ refused: stopped.error.message }, { headers, status: 409 });
  }
  holdCarry({ slot: { atMs: Date.now(), carried: stopped.value, fromCallId: id } });
  return NextResponse.json({ carried: turnId }, { headers });
}
