/**
 * Whether one record read could be missing a card the Queue really holds: a register a Queue row is built from, or an
 * overlay that withdraws one, did not arrive. It sits beside `./talkActionItems.ts` `actionItemProjection`, which
 * projects the rows from the same readings, so a register added there is added here in the same file pair.
 *
 * `read_card` asks it before reading the card the owner has open off the Queue on screen
 * (`../components/voice/drawnCard.ts`). The readings that only ORDER or stamp the rows — the currency check, the
 * workstream priorities, the deferrals — and the autonomy acts, which are Alignment cards and never a Queue row, are
 * left out on purpose: none of them can leave a row the Queue holds out of the record. Pure.
 */
import type { LiveState } from "../components/live/useLive";
import type { ActionItemReadings } from "./talkActionItems";

/**
 * Whether a register the Queue's rows are built from, or an overlay that withdraws one, is unread in this record read.
 *
 * @param readings the record read's registers and overlays
 * @returns true when any of them did not arrive, so a card the Queue holds may be absent from the record's rows
 */
export function queueRowsPartial({ readings }: { readings: ActionItemReadings }): boolean {
  const { hands, board, drafts, posts, reviews, imports, landing, reviewers, standing, spoken, steers } = readings;
  const membership: readonly LiveState<unknown>[] = [
    hands,
    board,
    drafts,
    posts,
    reviews,
    imports,
    landing,
    reviewers,
    standing,
    spoken,
  ];
  // A steer held on this call is judged against `talk steers`; unread, it keeps its card hidden.
  return steers.unread !== undefined || membership.some((state) => state.phase !== "ready");
}
