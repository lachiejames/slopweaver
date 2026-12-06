/*
 * The lines `github pr review-prepare` prints for the earlier passes on the branch it recorded first. Synthetic ids.
 */
import { describe, expect, it } from "vitest";

import {
  fallbackHeldFor,
  priorReviewRecordingLines,
  strictlyLaterClock,
} from "../../../../../cli/commands/github/prDescriptionReviewAutoRecord.js";

describe("strictlyLaterClock", () => {
  it("answers one millisecond past the last answer when the wall clock repeats or goes back, else the wall clock", () => {
    const reads = [
      "2026-12-06T10:00:00.000Z",
      "2026-12-06T10:00:00.000Z",
      "2026-12-06T09:59:59.000Z",
      "2026-12-06T10:00:05.000Z",
    ];
    const clock = strictlyLaterClock({ nowIso: () => reads.shift()! });
    expect([clock(), clock(), clock(), clock()]).toStrictEqual([
      "2026-12-06T10:00:00.000Z",
      "2026-12-06T10:00:00.001Z",
      "2026-12-06T10:00:00.002Z",
      "2026-12-06T10:00:05.000Z",
    ]);
  });
});

describe("fallbackHeldFor", () => {
  it("holds a Claude fallback review for the session that took it, and leaves a Codex one to record", () => {
    expect([
      fallbackHeldFor({ attempt: { attemptId: "R_1", reviewer: "claude-fallback" }, preparationId: "p1" }),
      fallbackHeldFor({ attempt: { attemptId: "A_1", reviewer: "codex" }, preparationId: "p1" }),
    ]).toStrictEqual([{ kind: "fallback", preparationId: "p1", reviewId: "R_1" }, undefined]);
  });
});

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
          { kind: "fallback", preparationId: "p4", reviewId: "R_4" },
          { kind: "unrecordable", preparationId: "p3", reason: "the packet diff does not read" },
        ],
      }),
    ).toStrictEqual([
      "description review: left preparation p0 unrecorded: a receipt recorded later on this branch supersedes it, " +
        "and recording it now would rank it as the newest review",
      "description review: recorded earlier pass A_1 (preparation p1) as receipt R_1, BROKEN, 3 unit(s) carried, so " +
        "the next review carries from it",
      "description review: left Claude fallback review R_4 (preparation p4) for the session that took it to record: " +
        "`github pr review-record --review R_4` there",
      "description review: could not record the review of preparation p3: the packet diff does not read",
    ]);
  });
});
