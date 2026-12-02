"use client";

/**
 * Opening a page takes a fresh reading of its own: the one hook the Queue's currency check and the Fleet page's own
 * readings share.
 *
 * One decision per opening (`../../lib/openingRefresh.ts`): once the first reading has arrived, the reading shown is
 * kept when it is under ten minutes old, and otherwise the page asks `/api/sync/<slug>` once. A run that records its
 * reading re-reads that one live channel alone; a failed run leaves the reading on screen as it was. No timer: a page
 * left open asks nothing more, and a tick's own reading reaches it through the ordinary poll.
 *
 * It answers where that decision stands, and takes a `context` its plan reads beside the reading, so a page can order
 * one reading after another: the Fleet page's board waits on its seats' outcome (`../../lib/fleetOpeningRefresh.ts`).
 */
import { useEffect, useRef, useState } from "react";

import type { OpeningRefreshOutcome, OpeningRefreshPlan } from "../../lib/openingRefresh";
import { takeReading } from "../live/takeReading";
import { type LiveState, refreshLive } from "../live/useLive";

/**
 * Take a page's own reading once per opening, when the one it shows is missing, unreadable or ten minutes old, and
 * re-read it once the run has recorded a new one.
 *
 * @param state the reading as the page draws it
 * @param planOf the page's opening decision over that reading — a module-level function, so the effect does not
 *   re-run for a new identity on every render
 * @param context what else the decision reads, held stable by the caller (a live state, an outcome word)
 * @param slug the sync row the page asks, `/api/sync/<slug>`
 * @param readsSlug the live channel the page re-reads once the run recorded its reading
 * @returns where this opening's decision stands
 */
export function useOpeningRefresh<T, C = undefined>({
  state,
  planOf,
  context,
  slug,
  readsSlug,
}: {
  state: LiveState<T>;
  planOf: (input: {
    state: LiveState<T>;
    context: C | undefined;
    asked: Readonly<Partial<Record<string, number>>>;
    settled: boolean;
    nowMs: number;
  }) => OpeningRefreshPlan;
  context?: C;
  slug: string;
  readsSlug: string;
}): OpeningRefreshOutcome {
  // Per mount, so each opening decides once; the route's own backoff bounds a remount across tabs.
  const asked = useRef<Record<string, number>>({});
  const settled = useRef(false);
  const [outcome, setOutcome] = useState<OpeningRefreshOutcome>("deciding");
  useEffect(() => {
    const plan = planOf({ asked: asked.current, context, nowMs: Date.now(), settled: settled.current, state });
    if (plan.kind === "wait") {
      return;
    }
    if (plan.kind === "skip") {
      // A settled opening already reported its outcome; only the first decision names one.
      if (!settled.current) {
        settled.current = true;
        setOutcome(plan.why === "fixture" ? "frozen" : "kept");
      }
      return;
    }
    // Settled before the request goes out, so a rerender while it runs never asks a second time.
    settled.current = true;
    const { forReading } = plan;
    asked.current[forReading] = Date.now();
    const take = async (): Promise<void> => {
      const taken = await takeReading({ forReading, slug });
      if (taken.phase === "taken") {
        refreshLive({ slug: readsSlug });
        setOutcome("taken");
        return;
      }
      setOutcome("not-taken");
    };
    void take();
  }, [state, planOf, context, slug, readsSlug]);
  return outcome;
}
