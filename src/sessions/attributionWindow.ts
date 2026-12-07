/**
 * The window `session attribute` reads, made of WHOLE UTC days only and the same for both model hosts.
 *
 * Claude usage is folded per UTC day (`./spendFold.ts`'s `DayModelUsage`), while a Codex pass carries an instant
 * (`createdAtIso`). A window that started mid-day would cover different spans of the two, so `--since` must name a
 * UTC midnight and is refused otherwise, never rounded. Today is left out for both, exactly as `session spend`'s
 * `windowDays` leaves it out: a partial day would make every reading depend on the hour it ran at.
 *
 * Pure.
 */
import { err, ok, type Result } from "#lib/result.js";

import { type AttributionError, AttributionErrors } from "./attributionErrors.js";
import { windowDays } from "./spendReport.js";

/** The seven whole UTC days `session spend` also defaults to. */
const DEFAULT_ATTRIBUTION_DAYS = 7;

/** Milliseconds in a day. */
const DAY_MS = 86_400_000;

/** One read window: `[sinceIso, untilIso)`, and the `YYYY-MM-DD` days it holds, oldest first. */
export interface AttributionWindow {
  readonly sinceIso: string;
  readonly untilIso: string;
  readonly days: readonly string[];
}

/** The window opening at a `--since` instant and closing at today's UTC midnight, or why it cannot. */
function windowSince({
  since,
  untilMs,
  observedAtIso,
}: {
  since: string;
  untilMs: number;
  observedAtIso: string;
}): Result<AttributionWindow, AttributionError> {
  const sinceMs = Date.parse(since);
  if (!Number.isFinite(sinceMs)) {
    return err(AttributionErrors.sinceUnreadable({ since }));
  }
  if (sinceMs % DAY_MS !== 0) {
    return err(AttributionErrors.sinceNotMidnight({ since }));
  }
  const untilIso = new Date(untilMs).toISOString();
  if (sinceMs >= untilMs) {
    return err(AttributionErrors.sinceNotPast({ since, untilIso }));
  }
  return ok({
    days: windowDays({ days: (untilMs - sinceMs) / DAY_MS, observedAtIso }),
    sinceIso: new Date(sinceMs).toISOString(),
    untilIso,
  });
}

/**
 * Resolve the window from `--days` or `--since`, observed at an instant.
 *
 * @param observedAtIso when the read runs; its UTC day is the excluded end
 * @param days `--days`, a whole number of days back from today's UTC midnight
 * @param since `--since`, an ISO instant that must be a UTC midnight before today's
 * @returns the window, or why the flags cannot make one
 */
export function attributionWindow({
  observedAtIso,
  days,
  since,
}: {
  observedAtIso: string;
  days: number | undefined;
  since: string | undefined;
}): Result<AttributionWindow, AttributionError> {
  if (days !== undefined && since !== undefined) {
    return err(AttributionErrors.windowFlagsConflict());
  }
  const untilMs = Date.parse(`${observedAtIso.slice(0, 10)}T00:00:00.000Z`);
  if (since !== undefined) {
    return windowSince({ observedAtIso, since, untilMs });
  }
  let count = DEFAULT_ATTRIBUTION_DAYS;
  if (days !== undefined) {
    count = days;
  }
  if (!Number.isInteger(count) || count < 1) {
    return err(AttributionErrors.daysTooFew({ days: count }));
  }
  return ok({
    days: windowDays({ days: count, observedAtIso }),
    sinceIso: new Date(untilMs - count * DAY_MS).toISOString(),
    untilIso: new Date(untilMs).toISOString(),
  });
}
