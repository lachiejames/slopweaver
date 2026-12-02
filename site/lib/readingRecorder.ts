/**
 * Who records a Fleet reading, said where the reading is drawn. Pure.
 *
 * Six Fleet readings were once recorded only by the supervisor tick, so a page opened with no tick running drew each one
 * as current however old it was. Three are now the page's own to take (`syncVerbs.ts`): listen status, fleet ceiling
 * and handover reconcile, beside the session watch and fleet burn it already took. The other three stay the tick's —
 * `machine capacity` spends a token at Anthropic, `handover wake` reseats parked runs, `fleet why` judges one tick's
 * readings — so where one of them is drawn and at least {@link OPEN_FRESH_MINUTES} old, the page says its age, who
 * took it, and that only the tick records it. An old reading is still the reading: this is provenance, never the
 * staleness mark, which means a read FAILED (`../components/console/StaleMark.tsx`).
 */
import { OPEN_FRESH_MINUTES } from "./openingRefresh";

/**
 * Who records a reading: the Fleet page's own opening (and the tick beside it), that opening only once it has recorded
 * the seats first — the Now view's board, which follows them (`fleetOpeningRefresh.ts`) — or the supervisor tick alone.
 */
export type ReadingRecorder = "fleet-opening" | "fleet-opening-after-seats" | "supervisor-tick";

/** A recorded reading's provenance, as a note about its age reads it. */
export interface ReadingProvenance {
  /** Who took the reading — a tick's label, or `sync-now` for a page's own. */
  readonly by: string;
  /** When the reading was true. */
  readonly observedAtIso: string;
}

/**
 * Whether a reading is old enough that the page says who records it — the opening rule's own ten minutes, so a reading
 * a page would retake reads as old exactly when the page would retake it. An instant that will not parse is old: the
 * page cannot vouch for it.
 *
 * @param observedAtIso when the reading was true
 * @param nowMs the instant the page is drawing at
 * @returns whether it is at least ten minutes old, or unreadable
 */
export function isReadingOld({ observedAtIso, nowMs }: { observedAtIso: string; nowMs: number }): boolean {
  const observedMs = Date.parse(observedAtIso);
  if (Number.isNaN(observedMs)) {
    return true;
  }
  return nowMs - observedMs >= OPEN_FRESH_MINUTES * 60_000;
}

/**
 * Who records a reading the Fleet page takes on opening, as one page draws it: the page itself, unless it is a
 * `?fixture=` page, which takes nothing (`fleetOpeningRefresh.ts`'s `viewOpeningRefreshPlan`) and so leaves the tick
 * as the only recorder there is.
 *
 * @param fixture the capture name the page's address carries, `undefined` off a fixture page
 * @returns the recorder that page's words name
 */
export function openingRecorderOf({ fixture }: { fixture: string | undefined }): ReadingRecorder {
  if (fixture !== undefined) {
    return "supervisor-tick";
  }
  return "fleet-opening";
}

/**
 * Who records the board reconcile the Now view joins its seats to: the opening, but only once it has recorded the
 * seats — a seat run that failed, or seats the page kept, leave the board unasked that opening
 * (`fleetOpeningRefresh.ts`'s `pairFollowerOpeningRefreshPlan`) — and the tick alone on a `?fixture=` page.
 *
 * @param fixture the capture name the page's address carries, `undefined` off a fixture page
 * @returns the recorder that page's words name
 */
export function pairedOpeningRecorderOf({ fixture }: { fixture: string | undefined }): ReadingRecorder {
  if (fixture !== undefined) {
    return "supervisor-tick";
  }
  return "fleet-opening-after-seats";
}

/**
 * The clause after "not recorded yet" saying who records the reading.
 *
 * @returns the clause, lower case, with no closing stop
 */
export function recorderClause({ recorder }: { recorder: ReadingRecorder }): string {
  if (recorder === "fleet-opening") {
    return "opening this page records it, as the supervisor tick does";
  }
  if (recorder === "fleet-opening-after-seats") {
    return "opening this page records it once the page has recorded the seats, as the supervisor tick does";
  }
  return "only the supervisor tick records it";
}

/**
 * The sentence a tile draws in a reading's place when nothing has recorded it yet.
 *
 * @param subject what is missing, in sentence case ("The board reconcile")
 * @returns the sentence
 */
export function notRecordedSentence({ subject, recorder }: { subject: string; recorder: ReadingRecorder }): string {
  const clause = recorderClause({ recorder });
  return `${subject} is not recorded yet. ${clause.charAt(0).toUpperCase()}${clause.slice(1)}.`;
}

/**
 * The words after an old supervisor-only reading's age: who took it, and that only the tick records it.
 *
 * @returns the words, opening on the separator
 */
export function supervisorReadingWords({ by }: { by: string }): string {
  return `· by ${by} · recorded only by the supervisor tick`;
}

/**
 * The provenance an old-reading note draws for a supervisor-only reading, or nothing to draw: no reading in hand, or a
 * `?fixture=` page, whose readings are a frozen capture rather than the tick's — already said once by the page's
 * FIXTURE label, and old by construction.
 *
 * @param fixture the capture name a `?fixture=` page froze its readings to
 * @param reading the recorded reading, when one is in hand
 * @returns who took it and when, or `undefined`
 */
export function supervisorProvenanceOf({
  fixture,
  reading,
}: {
  fixture: string | undefined;
  reading: ReadingProvenance | undefined;
}): ReadingProvenance | undefined {
  if (fixture !== undefined || reading === undefined) {
    return undefined;
  }
  return { by: reading.by, observedAtIso: reading.observedAtIso };
}

/**
 * The wake reading's provenance: who recorded it, and the instant its own report read the parked pull requests at —
 * the document's, which the band's age has always said, never the envelope's.
 *
 * @param reading the recorded wake reading, when one is in hand
 * @returns who took it and when it read the pull requests, or `undefined` with no wake in hand
 */
export function wakeProvenanceOf({
  reading,
}: {
  reading: { readonly by: string; readonly value: { readonly observedAtIso: string } } | undefined;
}): ReadingProvenance | undefined {
  if (reading === undefined) {
    return undefined;
  }
  return { by: reading.by, observedAtIso: reading.value.observedAtIso };
}
