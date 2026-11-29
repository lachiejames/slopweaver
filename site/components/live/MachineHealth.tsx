"use client";

/**
 * The installation's two health readings — whether a Slack tag would be answered, and what the machine can carry — as
 * the one line the Fleet page keeps. Both read the readings LEDGER, never the verb: a page polling a verb would pay it
 * every twenty seconds (`liveVerbs.ts`).
 *
 * They have different recorders. `listen status` is local and cheap, so opening the page takes it once when the one
 * shown is missing or ten minutes old (`useFleetOpeningRefresh.ts`), as the supervisor tick also does. `machine
 * capacity` probes each Claude plan with a token spent at Anthropic and publishes capacity alerts, so it stays the
 * tick's alone, and an old one says its age, who took it and that only the tick records it.
 */
import type { ReactElement, ReactNode } from "react";

import {
  openingRecorderOf,
  type ReadingRecorder,
  recorderClause,
  supervisorProvenanceOf,
} from "../../lib/readingRecorder";
import { FLEET_NOW_OPENING_ORDER } from "./fleetNowOpeningOrder";
import { ReadMark, ReadStandIn } from "./LiveMarks";
import { isReadingNotRecorded, type RecordedReading } from "./reading";
import type { Capacity, Listener } from "./readNow";
import { readRecordedCapacity, readRecordedListener } from "./recordedReaders";
import { SupervisorReadingNote } from "./SupervisorReadingNote";
import { useFleetOpeningRefresh } from "./useFleetOpeningRefresh";
import { useLive } from "./useLive";

/** The fast lane's poll interval: a cadence for noticing a NEW reading, not a verb run. */
const FAST_POLL_MS = 20_000;

/**
 * What a fact reads when nothing has recorded it yet: an answer naming its recorder, never a failed read.
 *
 * @returns the words
 */
function notRecordedWords({ recorder }: { recorder: ReadingRecorder }): string {
  return `not recorded yet, and ${recorderClause({ recorder })}`;
}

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
 * read its staleness mark, rather than reading as healthy; one never recorded says so in words, naming its recorder.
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
  // Opening the page takes its own listener reading when the one shown is missing or ten minutes old.
  useFleetOpeningRefresh({ fixture, readsSlug: "listener-reading", state: listener, syncSlug: "listener-status" });
  let listenerFact: ReactNode;
  if (listener.phase !== "ready") {
    listenerFact = <ReadStandIn state={listener} subject="the listener" />;
  } else if (isReadingNotRecorded(listener.value)) {
    listenerFact = (
      <>
        {notRecordedWords({ recorder: openingRecorderOf({ fixture }) })}{" "}
        <ReadMark state={listener} subject="The listener" />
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
        {notRecordedWords({ recorder: "supervisor-tick" })} <ReadMark state={capacity} subject="The machine" />
      </>
    );
  } else {
    const machine = capacity.value.value;
    const provenance = supervisorProvenanceOf({ fixture, reading: capacity.value });
    capacityFact = (
      <>
        {capacityTag({ capacity: machine })}, load {String(machine.load1)} of {String(machine.loadHold)}{" "}
        <ReadMark state={capacity} subject="The machine" />
        {provenance !== undefined && <SupervisorReadingNote reading={provenance} subject="capacity" />}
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
