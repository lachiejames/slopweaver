"use client";

/**
 * Opening the Fleet page takes its own readings, so what it draws never depends on a supervisor tick having run.
 *
 * Calls of the shared opening hook (`../console/useOpeningRefresh.ts`), each over the Fleet page's own decision
 * (`../../lib/fleetOpeningRefresh.ts`), made where the state the page draws is owned:
 *
 * - the Now view: fleet burn (`fleet-burn` → `burn-reading`) and fleet ceiling (`fleet-ceiling` → `ceiling-reading`)
 *   one at a time, and its seats and board as ONE pair — the seats (`session-watch` → `watch-reading`) first, the
 *   board (`handover-reconcile` → `reconcile-reading`) after them, because the view joins the two only when one taker
 *   recorded both;
 * - the health line: listen status (`listener-status` → `listener-reading`);
 * - the Next view: the board alone, which it joins to nothing.
 *
 * Each decides once per opening. `machine capacity`, `handover wake` and `fleet why` are not taken here: the page
 * states their age and that only the supervisor tick records them (`../../lib/syncVerbs.ts` says why each).
 */
import { useMemo } from "react";

import {
  pairFollowerOpeningRefreshPlan,
  pairLeadOpeningRefreshPlan,
  viewOpeningRefreshPlan,
} from "../../lib/fleetOpeningRefresh";
import { useOpeningRefresh } from "../console/useOpeningRefresh";
import type { RecordedReading } from "./reading";
import type { LiveState } from "./useLive";

/**
 * Take one of the Fleet page's own readings once per opening, when the one shown is missing, not recorded or ten
 * minutes old, and re-read it once its run has recorded a new one. A `?fixture=` page takes none.
 *
 * @param state the reading as the page draws it
 * @param fixture the capture name the page's address carries, which takes nothing whether or not this reading is
 *   frozen to it
 * @param syncSlug the sync row the page asks, `/api/sync/<slug>`
 * @param readsSlug the live channel re-read once the run recorded its reading
 */
export function useFleetOpeningRefresh<T>({
  state,
  fixture,
  syncSlug,
  readsSlug,
}: {
  state: LiveState<RecordedReading<T>>;
  fixture: string | undefined;
  syncSlug: string;
  readsSlug: string;
}): void {
  useOpeningRefresh({ context: fixture, planOf: viewOpeningRefreshPlan, readsSlug, slug: syncSlug, state });
}

/**
 * Take the Now view's seats and board as one pair once per opening: the seats when either is old or the two are not
 * one taker's, then the board after the seats' decision — retaken whatever its age once the seats were.
 *
 * @param seats the session watch reading the seats draw
 * @param board the handover reconcile reading the seats are joined to
 * @param fixture the capture name the page's address carries, which takes neither — even a capture that would not read
 */
export function useNowPairOpeningRefresh<S, B>({
  seats,
  board,
  fixture,
}: {
  seats: LiveState<RecordedReading<S>>;
  board: LiveState<RecordedReading<B>>;
  fixture: string | undefined;
}): void {
  // Held stable, since the opening effect re-decides on a new context identity.
  const leadContext = useMemo(() => ({ board, fixture }), [board, fixture]);
  const seatsOutcome = useOpeningRefresh({
    context: leadContext,
    planOf: pairLeadOpeningRefreshPlan,
    readsSlug: "watch-reading",
    slug: "session-watch",
    state: seats,
  });
  useOpeningRefresh({
    context: seatsOutcome,
    planOf: pairFollowerOpeningRefreshPlan,
    readsSlug: "reconcile-reading",
    slug: "handover-reconcile",
    state: board,
  });
}
