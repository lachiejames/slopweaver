/*
 * The one predicate every reader of "a reviewer is still working on this ask" asks, in a leaf of its own: the
 * lease posture, the sweep's surface read, the watch line, and the open verb's refusal to boot a second reviewer
 * beside a working one. It reads two files' worth of evidence and imports nothing but their types, so none of
 * those readers has to load `./reviewPoll.ts`'s liveness classification to ask it.
 */
import type { ReviewRecord } from "./review.js";
import type { VerdictFileRead } from "./reviewPoll.js";

/**
 * Whether a review round is still IN FLIGHT: its record was never released and its recorded reviewer has not
 * written its own verdict. An absent, invalid or previous-round (`superseded`) file all leave it in flight — none
 * of them is evidence the recorded reviewer finished. Pure, and judged on files alone; live harness truth is
 * `--poll`'s and `--close`'s.
 *
 * @param record the round's record
 * @param verdictRead how its verdict file read, from `readVerdictFile`
 * @returns true while that round's reviewer may still be working
 */
export function reviewRoundInFlight({
  record,
  verdictRead,
}: {
  record: Pick<ReviewRecord, "releasedAt">;
  verdictRead: Pick<VerdictFileRead, "kind">;
}): boolean {
  return record.releasedAt === undefined && verdictRead.kind !== "present";
}
