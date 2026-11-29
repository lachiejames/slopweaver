/**
 * The Fleet page's supervisor-tick readings, each taking the answer that its producer has recorded nothing yet. Their
 * allowlist rows declare `NO_READING` as the expected-empty exit (`../../lib/liveVerbs.ts`), so a home whose tick never
 * recorded one hands the page that answer in-band; each reader here is the producer's own envelope reader lifted by
 * {@link recordedReaderOf}. One module, so every component polling a slug reads it through the same function.
 */

import type { LiveState } from "../../lib/liveState";
import type { UsageRead } from "../../lib/planMeters";
import { readFleetBurnReading } from "./readFleetBurn";
import { readFleetWhyReading, readSeatCeilingReading } from "./readGlance";
import { isReadingNotRecorded, type Reading, type RecordedReading, recordedReaderOf } from "./reading";
import { readCapacityReading, readListenerReading } from "./readNow";
import { readWakeReading } from "./readWakeReading";
import { readReconcileReading } from "./readWorkstreams";

/** `reading last --producer "handover reconcile"`. */
export const readRecordedReconcile = recordedReaderOf({ read: readReconcileReading });

/** `reading last --producer "handover wake"`. */
export const readRecordedWake = recordedReaderOf({ read: readWakeReading });

/** `reading last --producer "listen status"`. */
export const readRecordedListener = recordedReaderOf({ read: readListenerReading });

/** `reading last --producer "machine capacity"`. */
export const readRecordedCapacity = recordedReaderOf({ read: readCapacityReading });

/** `reading last --producer "fleet ceiling"`. */
export const readRecordedCeiling = recordedReaderOf({ read: readSeatCeilingReading });

/** `reading last --producer "fleet why"`. */
export const readRecordedWhy = recordedReaderOf({ read: readFleetWhyReading });

/** `reading last --producer "fleet burn"`. */
export const readRecordedBurn = recordedReaderOf({ read: readFleetBurnReading });

/**
 * A recorded channel as the Fleet usage block reads it: in flight, failed with the route's reason, never recorded, or
 * the part of its value the block draws. A figure off a reading not yet in hand is a spinner or a staleness mark, never
 * a sentence, and one its producer never recorded says so in words.
 *
 * @param pick the part of a recorded reading the block draws
 * @returns the read
 */
export function usageReadOf<T, V>({
  state,
  pick,
}: {
  state: LiveState<RecordedReading<T>>;
  pick: (reading: Reading<T>) => V;
}): UsageRead<V> {
  if (state.phase === "ready") {
    const reading = state.value;
    if (isReadingNotRecorded(reading)) {
      return { phase: "not-recorded" };
    }
    return { phase: "ready", value: pick(reading) };
  }
  if (state.phase === "loading") {
    return { phase: "loading" };
  }
  return { phase: "not-measured", why: state.why };
}
