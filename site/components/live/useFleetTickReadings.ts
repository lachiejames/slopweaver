"use client";

import type { SeatCeiling } from "../../lib/fleetGlance";
/**
 * The readings Fleet's Now view judges the fleet's state from beside the seats: the machine's hold and the plans'
 * ceilings, each host's burn, why the fleet is not running more, and the state's history. Each is a recording off the
 * readings ledger: the burn and the ceiling also the page's own opening refresh (`useFleetOpeningRefresh.ts`), the
 * capacity and the why the supervisor tick's alone.
 */
import type { FleetHistory } from "../../lib/fleetHistory";
import type { FleetBurn } from "../../lib/planMeters";
import { FLEET_NOW_OPENING_ORDER } from "./fleetNowOpeningOrder";
import { readFleetHistory } from "./readFleetHistory";
import type { FleetWhy } from "./readGlance";
import type { RecordedReading } from "./reading";
import type { Capacity } from "./readNow";
import { readRecordedBurn, readRecordedCapacity, readRecordedCeiling, readRecordedWhy } from "./recordedReaders";
import { type LiveState, useLive } from "./useLive";

/**
 * The fast lane's poll interval, the same twenty seconds the console uses.
 *
 * Every reading on Now but one comes off the readings ledger, never the verb: `reading last` is a file read. The
 * documents it carries were taken by the supervisor tick, or — for the seats, the board, the burn, the ceiling and the
 * listener — by the page's own
 * opening refresh through the sync route (`useFleetOpeningRefresh.ts`), once per opening and never on this poll
 * (`liveVerbs.ts` says why a drain must not run on a page's timer). Twenty seconds is therefore a cadence for noticing
 * a NEW reading, not a cost the machine pays. The live machine and the `machine series` sample Now keeps asking for
 * are `NowLiveMachine`'s own.
 */
export const FAST_POLL_MS = 20_000;

/**
 * How often the history fold re-reads `fleet history`, so its newest span follows the badge to the next tick rather
 * than staying at the one the page opened on. Five minutes: the supervisor ticks every quarter hour or so, and one
 * read is a cold CLI start plus a backward read of a day of the tick ledger, 4.6s on a 250 MB ledger (`time slopweaver
 * fleet history --hours 24 --json`) — a cost a page left open should not pay every twenty seconds.
 */
const HISTORY_POLL_MS = 300_000;

/**
 * Read the tick's recordings Now's glance joins to the seats. A fixture freezes the capacity and ceiling with the
 * seats; the burn, the why and the history have no capture committed, so a fixture page draws each as not measured
 * rather than as this machine's live one.
 *
 * @param fixture the capture `?fixture=` names
 * @returns each reading's live state
 */
export function useFleetTickReadings({ fixture }: { fixture: string | undefined }): {
  readonly burnState: LiveState<RecordedReading<FleetBurn>>;
  readonly capacityState: LiveState<RecordedReading<Capacity>>;
  readonly ceilingState: LiveState<RecordedReading<SeatCeiling>>;
  readonly historyState: LiveState<FleetHistory>;
  readonly whyState: LiveState<RecordedReading<FleetWhy>>;
} {
  const capacityState = useLive({
    everyMs: FAST_POLL_MS,
    fixture,
    openingOrder: FLEET_NOW_OPENING_ORDER["capacity-reading"],
    read: readRecordedCapacity,
    slug: "capacity-reading",
  });
  const ceilingState = useLive({
    everyMs: FAST_POLL_MS,
    fixture,
    openingOrder: FLEET_NOW_OPENING_ORDER["ceiling-reading"],
    read: readRecordedCeiling,
    slug: "ceiling-reading",
  });
  const burnState = useLive({
    everyMs: FAST_POLL_MS,
    fixture,
    openingOrder: FLEET_NOW_OPENING_ORDER["burn-reading"],
    read: readRecordedBurn,
    slug: "burn-reading",
  });
  const whyState = useLive({
    everyMs: FAST_POLL_MS,
    fixture,
    openingOrder: FLEET_NOW_OPENING_ORDER["why-reading"],
    read: readRecordedWhy,
    slug: "why-reading",
  });
  // Read when the page opens and again on its own slow cadence, so its newest span follows the badge.
  const historyState = useLive({
    everyMs: HISTORY_POLL_MS,
    fixture,
    openingOrder: FLEET_NOW_OPENING_ORDER["fleet-history"],
    read: readFleetHistory,
    slug: "fleet-history",
  });
  return { burnState, capacityState, ceilingState, historyState, whyState };
}
