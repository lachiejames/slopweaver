"use client";

/*
 * The provenance a Fleet reading only the supervisor tick records carries once it is old. Its own file, not
 * `LiveMarks.tsx`: that is a leaf most of the console imports, and this note keeps a clock (`useNow`), whose module
 * imports `LiveMarks.tsx` back.
 */
import type { ReactElement } from "react";

import { isReadingOld, type ReadingProvenance, supervisorReadingWords } from "../../lib/readingRecorder";
import { useNow } from "../console/QueueSections";
import { ReadingAge } from "./ReadingAge";

/** How often an old-reading note re-judges its age: `ReadingAge`'s own ten seconds, so the two never disagree. */
const OLD_TICK_MS = 10_000;

/**
 * Beside a reading only the supervisor tick records, once it is ten minutes old: its age, who took it, and that only
 * the tick records it — so an old capacity, wake or why never reads as current on a page that cannot retake it. The
 * age keeps counting, and a reading that turns old while the page is open grows the note. Nothing while it is young.
 *
 * @param subject what the reading is, mid-sentence ("capacity"), to say its age; absent where the line beside it
 *   already draws that age, so the note adds only who took it
 * @param reading who took it and when it was true
 * @returns the note, or nothing for a young reading
 */
export function SupervisorReadingNote({
  subject,
  reading,
}: {
  subject?: string;
  reading: ReadingProvenance;
}): ReactElement | null {
  const nowMs = useNow({ everyMs: OLD_TICK_MS });
  if (!isReadingOld({ nowMs, observedAtIso: reading.observedAtIso })) {
    return null;
  }
  return (
    <span className="text-[0.76rem] text-muted-foreground" data-supervisor-reading>
      {" "}
      {subject !== undefined && (
        <>
          {subject} read <ReadingAge iso={reading.observedAtIso} />{" "}
        </>
      )}
      {supervisorReadingWords({ by: reading.by })}
    </span>
  );
}
