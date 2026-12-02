/**
 * The line saying why the agents tile's seats were not joined to the board.
 */
import { type ReactElement } from "react";

import { boardGapLine, type NowJoinGap } from "../../lib/nowSeats";
import { notRecordedSentence, pairedOpeningRecorderOf } from "../../lib/readingRecorder";
import { ReadingIndicator } from "../console/ReadingIndicator";
import { StaleMark } from "../console/StaleMark";
import { holdsNotRecorded, type RecordedReading } from "./reading";
import { type Reconcile } from "./readWorkstreams";
import { type LiveState } from "./useLive";

/**
 * Why the seats were not joined to the board: a spinner while the board reading has not arrived, a staleness mark
 * whose hover carries the route's own sentence when it could not be read, a plain line when the supervisor tick has
 * never recorded one, and the refusal's reason in words only when a reading is held and still refused the join.
 *
 * @param board the reconcile reading's channel, as it stands
 * @param fixture the capture name the page's address carries, which takes no reading of its own
 * @param reason the join's own refusal
 * @returns the line
 */
export function BoardGap({
  board,
  fixture,
  reason,
}: {
  board: LiveState<RecordedReading<Reconcile>>;
  fixture: string | undefined;
  reason: NowJoinGap;
}): ReactElement {
  if (holdsNotRecorded({ state: board })) {
    return (
      <p className="text-[0.8rem] text-muted-foreground">
        {notRecordedSentence({ recorder: pairedOpeningRecorderOf({ fixture }), subject: "The board reconcile" })} Until
        then seats read working or stopped only.
      </p>
    );
  }
  if (board.phase === "loading") {
    return <ReadingIndicator label="Reading the board to join the seats to" block />;
  }
  if (board.phase === "not-measured") {
    return (
      <StaleMark
        facts={[
          {
            subject: "the board reading, which places each seat on a row",
            why: `${board.why}, so seats read working or stopped only`,
          },
        ]}
        block
      />
    );
  }
  return <p className="text-[0.8rem] text-muted-foreground">{boardGapLine({ reason })}</p>;
}
