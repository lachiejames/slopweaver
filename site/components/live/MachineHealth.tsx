"use client";

/**
 * The installation's two health readings the supervisor tick records — whether a Slack tag would be
 * answered, and what the machine can carry — as the one line the Fleet page keeps. Both read the readings LEDGER,
 * never the verb: `listen status` and `machine capacity` are the tick's to run, and a page polling them would pay a
 * verb every twenty seconds (`liveVerbs.ts`).
 */
import type { ReactElement, ReactNode } from "react";

import { FLEET_NOW_OPENING_ORDER } from "./fleetNowOpeningOrder";
import { ReadMark, ReadStandIn } from "./LiveMarks";
import { isReadingNotRecorded, type RecordedReading } from "./reading";
import type { Capacity, Listener } from "./readNow";
import { readRecordedCapacity, readRecordedListener } from "./recordedReaders";
import { useLive } from "./useLive";

/** What either fact reads when the supervisor tick has never recorded it: an answer, never a failed read. */
const NOT_RECORDED = "not recorded yet, and the supervisor tick records it";

/** The fast lane's poll interval: a cadence for noticing a NEW tick's reading, not a verb run. */
const FAST_POLL_MS = 20_000;

/**
 * The capacity verdict as one word, in the verb's own terms.
 *
 * @returns `HOLD on <subjects>`, `ALERT` or `clear`
 */
function capacityTag({ capacity }: { capacity: Capacity }): string {
  if (capacity.hold) {
    return `HOLD on ${capacity.holdSubjects.join(", ")}`;
  }
  if (capacity.alert) {
    return "ALERT";
  }
  return "clear";
}

/**
 * The listener's grade and the machine's verdict in one line. A reading still loading draws its spinner, and one not
 * read its staleness mark, rather than reading as healthy; one the tick never recorded says so in words.
 *
 * @param fixture the capture name a `?fixture=` page froze its readings to
 * @returns the line
 */
export function MachineHealthLine({ fixture }: { fixture: string | undefined }): ReactElement {
  const listener = useLive<RecordedReading<Listener>>({
    everyMs: FAST_POLL_MS,
    fixture,
    openingOrder: FLEET_NOW_OPENING_ORDER["listener-reading"],
    read: readRecordedListener,
    slug: "listener-reading",
  });
  const capacity = useLive<RecordedReading<Capacity>>({
    everyMs: FAST_POLL_MS,
    fixture,
    openingOrder: FLEET_NOW_OPENING_ORDER["capacity-reading"],
    read: readRecordedCapacity,
    slug: "capacity-reading",
  });
  let listenerFact: ReactNode;
  if (listener.phase !== "ready") {
    listenerFact = <ReadStandIn state={listener} subject="the listener" />;
  } else if (isReadingNotRecorded(listener.value)) {
    listenerFact = (
      <>
        {NOT_RECORDED} <ReadMark state={listener} subject="The listener" />
      </>
    );
  } else {
    listenerFact = (
      <>
        {listener.value.value.grade} <ReadMark state={listener} subject="The listener" />
      </>
    );
  }
  let capacityFact: ReactNode;
  if (capacity.phase !== "ready") {
    capacityFact = <ReadStandIn state={capacity} subject="the machine" />;
  } else if (isReadingNotRecorded(capacity.value)) {
    capacityFact = (
      <>
        {NOT_RECORDED} <ReadMark state={capacity} subject="The machine" />
      </>
    );
  } else {
    const machine = capacity.value.value;
    capacityFact = (
      <>
        {capacityTag({ capacity: machine })}, load {String(machine.load1)} of {String(machine.loadHold)}{" "}
        <ReadMark state={capacity} subject="The machine" />
      </>
    );
  }
  return (
    <p className="mt-2 mb-0 text-[0.8rem] text-muted-foreground">
      {fixture !== undefined && <strong>FIXTURE {fixture} · </strong>}
      listener {listenerFact} · machine {capacityFact}
    </p>
  );
}
