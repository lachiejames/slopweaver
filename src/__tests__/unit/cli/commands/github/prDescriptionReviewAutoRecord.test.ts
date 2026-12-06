/*
 * The lines `github pr review-prepare` prints for the earlier passes on the branch it recorded first. Synthetic ids.
 */
import { describe, expect, it } from "vitest";

import { priorReviewRecordingLines } from "../../../../../cli/commands/github/prDescriptionReviewAutoRecord.js";

describe("priorReviewRecordingLines", () => {
  it("prints nothing when nothing on the branch was unrecorded, or only a pass still without a verdict", () => {
    expect([
      priorReviewRecordingLines({ outcomes: [] }),
      priorReviewRecordingLines({ outcomes: [{ kind: "no-verdict", preparationId: "p1" }] }),
    ]).toStrictEqual([[], []]);
  });

  it("names each recorded, superseded and unrecordable preparation on its own line, in order", () => {
    expect(
      priorReviewRecordingLines({
        outcomes: [
          { kind: "superseded", preparationId: "p0" },
          { carried: 3, kind: "recorded", preparationId: "p1", receiptId: "R_1", reviewId: "A_1", verdict: "BROKEN" },
          { kind: "no-verdict", preparationId: "p2" },
          { kind: "unrecordable", preparationId: "p3", reason: "the packet diff does not read" },
        ],
      }),
    ).toStrictEqual([
      "description review: left preparation p0 unrecorded: a receipt recorded later on this branch supersedes it, " +
        "and recording it now would rank it as the newest review",
      "description review: recorded earlier pass A_1 (preparation p1) as receipt R_1, BROKEN, 3 unit(s) carried, so " +
        "the next review carries from it",
      "description review: could not record the review of preparation p3: the packet diff does not read",
    ]);
  });
});
