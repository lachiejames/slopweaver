/**
 * Whether opening the Fleet page takes its own readings: session watch, fleet burn, fleet ceiling, listen status and
 * handover reconcile.
 *
 * Each draws the latest recorded reading from the ledger. Before this, only a running supervisor tick recorded any of
 * them, so a page opened with no tick running showed weeks-old seats as working. Opening the page now asks each one's
 * sync row once (`syncVerbs.ts`) when the reading it shows is missing, unreadable, or {@link OPEN_FRESH_MINUTES} old —
 * the one opening rule every page shares (`openingRefresh.ts`), where its three bounds are stated.
 *
 * What is the Fleet page's own is the projection: every reading is aged from the ledger reading's own
 * `observedAtIso`, the instant the verb read the machine, and a reading the ledger holds as NOT recorded names no
 * reading at all, so opening the page asks over none.
 *
 * And one PAIR. The Now view joins its seats to the board only when one taker recorded both, the board after the
 * seats (`nowSeats.ts`, `different-tick`). Taken one at a time, the page would record a `sync-now` board beside the
 * tick's seats and refuse its own join. So the seats LEAD — asked when they are old, when the board is, or when the
 * two shown are not one taker's — and the board FOLLOWS, waiting for the seats' decision, retaken whatever its age
 * once the seats were, and never asked on its own. Pure.
 */
import { isReadingNotRecorded, type Reading, type RecordedReading } from "../components/live/reading";
import type { LiveState } from "./liveState";
import { type OpeningRefreshOutcome, type OpeningRefreshPlan, openingRefreshPlan } from "./openingRefresh";
import { NO_READING_ID, pageMayAsk } from "./syncFreshness";

/**
 * The live recorded reading a state shows, or `undefined` while it shows none — loading, failed, never recorded, or
 * frozen to a fixture, whose taker is a capture's and so never one a live opening could be asked to match.
 */
function shownReading<T>({ state }: { state: LiveState<RecordedReading<T>> }): Reading<T> | undefined {
  if (state.phase !== "ready" || state.fixture !== undefined || isReadingNotRecorded(state.value)) {
    return undefined;
  }
  return state.value;
}

/**
 * Decide what opening the Fleet page does about one recorded reading it shows.
 *
 * @param state the reading as the page draws it
 * @param asked when this page last asked over each reading, keyed by reading id
 * @param settled whether this opening has already decided
 * @param nowMs the instant the page is deciding at
 * @returns the plan
 */
export function recordedOpeningRefreshPlan<T>({
  state,
  asked,
  settled,
  nowMs,
}: {
  state: LiveState<RecordedReading<T>>;
  asked: Readonly<Partial<Record<string, number>>>;
  settled: boolean;
  nowMs: number;
}): OpeningRefreshPlan {
  return openingRefreshPlan({
    asked,
    nowMs,
    // A reading the ledger holds as not recorded names no reading, so the page asks over none.
    readingOf: (reading) => {
      if (isReadingNotRecorded(reading)) {
        return undefined;
      }
      return { observedAtIso: reading.observedAtIso, readingId: reading.readingId };
    },
    settled,
    state,
  });
}

/**
 * Decide what opening a Fleet view does about one reading it takes on its own, given the capture a `?fixture=` address
 * names: a fixture page takes nothing, even where that view draws its readings live and so carries no frozen stamp of
 * its own (the Next view), since a capture address is a page being looked at, never one that writes a reading.
 *
 * @param state the reading as the page draws it
 * @param context the capture name the address carries, or `undefined` off a fixture page
 * @param asked when this page last asked over each reading, keyed by reading id
 * @param settled whether this opening has already decided
 * @param nowMs the instant the page is deciding at
 * @returns the plan
 */
export function viewOpeningRefreshPlan<T>({
  state,
  context,
  asked,
  settled,
  nowMs,
}: {
  state: LiveState<RecordedReading<T>>;
  context: string | undefined;
  asked: Readonly<Partial<Record<string, number>>>;
  settled: boolean;
  nowMs: number;
}): OpeningRefreshPlan {
  if (context !== undefined) {
    return { kind: "skip", why: "fixture" };
  }
  return recordedOpeningRefreshPlan({ asked, nowMs, settled, state });
}

/**
 * Decide what opening the Now view does about the reading that LEADS a joined pair — the seats. Its own rule first;
 * a lead it would keep is still asked when its partner would be asked, or when the two shown are not one taker's.
 *
 * @param state the leading reading as the page draws it
 * @param context the partner reading — the board the seats are joined to — and the capture a `?fixture=` address
 *   names, which takes nothing
 * @param asked when this page last asked over each reading, keyed by reading id
 * @param settled whether this opening has already decided
 * @param nowMs the instant the page is deciding at
 * @returns the plan
 */
export function pairLeadOpeningRefreshPlan<L, P>({
  state,
  context,
  asked,
  settled,
  nowMs,
}: {
  state: LiveState<RecordedReading<L>>;
  context: { readonly board: LiveState<RecordedReading<P>>; readonly fixture: string | undefined } | undefined;
  asked: Readonly<Partial<Record<string, number>>>;
  settled: boolean;
  nowMs: number;
}): OpeningRefreshPlan {
  // A fixture address takes nothing, even where its capture would not read and the seats carry no frozen stamp.
  const own = viewOpeningRefreshPlan({ asked, context: context?.fixture, nowMs, settled, state });
  const lead = shownReading({ state });
  if (own.kind !== "skip" || own.why !== "fresh" || lead === undefined || context === undefined) {
    return own;
  }
  const { board } = context;
  if (board.phase === "loading") {
    return { kind: "wait" };
  }
  const partnerAsks = recordedOpeningRefreshPlan({ asked: {}, nowMs, settled: false, state: board }).kind === "ask";
  const partner = shownReading({ state: board });
  const twoTakers = partner !== undefined && partner.by !== lead.by;
  if (!partnerAsks && !twoTakers) {
    return own;
  }
  if (!pageMayAsk({ asked, nowMs, readingId: lead.readingId })) {
    return { kind: "skip", why: "already-asked" };
  }
  return { forReading: lead.readingId, kind: "ask" };
}

/**
 * Decide what opening the Now view does about the reading that FOLLOWS a joined pair — the board. It waits for the
 * lead's decision; once the lead recorded a new reading it is asked whatever its own age, so the pair is one taker's;
 * and otherwise — the lead kept, frozen, or its run failed — it is not asked at all, since the lead decided for both.
 *
 * @param state the following reading as the page draws it
 * @param context where the lead's opening decision stands
 * @param asked when this page last asked over each reading, keyed by reading id
 * @param settled whether this opening has already decided
 * @param nowMs the instant the page is deciding at
 * @returns the plan
 */
export function pairFollowerOpeningRefreshPlan<P>({
  state,
  context,
  asked,
  settled,
  nowMs,
}: {
  state: LiveState<RecordedReading<P>>;
  context: OpeningRefreshOutcome | undefined;
  asked: Readonly<Partial<Record<string, number>>>;
  settled: boolean;
  nowMs: number;
}): OpeningRefreshPlan {
  if (settled) {
    return { kind: "skip", why: "settled" };
  }
  if (context === undefined || context === "deciding") {
    return { kind: "wait" };
  }
  // Seats frozen to a fixture are joined to no live board, so the board is taken for nothing.
  if (context === "frozen") {
    return { kind: "skip", why: "fixture" };
  }
  // The lead already judged the pair: it kept the seats only when the board it saw needed no asking and was the same
  // taker's, and a board taken beside seats whose run failed would be a second taker's. Judged again here, a board that
  // aged or changed taker after the lead settled would be asked beside seats nobody asked — the join refused.
  if (context !== "taken") {
    return { kind: "skip", why: "pair-lead-decided" };
  }
  if (state.phase === "loading") {
    return { kind: "wait" };
  }
  if (state.phase === "ready" && state.fixture !== undefined) {
    return { kind: "skip", why: "fixture" };
  }
  let forReading = NO_READING_ID;
  const shown = shownReading({ state });
  if (shown !== undefined) {
    forReading = shown.readingId;
  }
  if (!pageMayAsk({ asked, nowMs, readingId: forReading })) {
    return { kind: "skip", why: "already-asked" };
  }
  return { forReading, kind: "ask" };
}
