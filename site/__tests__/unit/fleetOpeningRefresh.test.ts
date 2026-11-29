/*
 * Opening the Fleet page takes its own readings once each, when the one shown is missing, not recorded or ten minutes
 * old — aged from the ledger reading's own observedAtIso. The seats and the board are one PAIR: the Now view joins
 * them only when one taker recorded both, the board after the seats, so the seats lead and the board follows.
 */
import { describe, expect, it } from "vitest";

import type { RecordedReading } from "../../components/live/reading";
import {
  pairFollowerOpeningRefreshPlan,
  pairLeadOpeningRefreshPlan,
  recordedOpeningRefreshPlan,
  viewOpeningRefreshPlan,
} from "../../lib/fleetOpeningRefresh";
import type { LiveState } from "../../lib/liveState";

const NOW = Date.parse("2026-11-20T08:00:00.000Z");
/** Under ten minutes before {@link NOW}: a reading the page keeps. */
const YOUNG = "2026-11-20T07:55:00.000Z";
/** Weeks before {@link NOW}: a reading the page retakes. */
const OLD = "2026-10-28T08:00:00.000Z";

/**
 * A recorded reading drawn ready, read at `observedAtIso` and taken by `by`.
 *
 * @returns the state
 */
function readyOf({
  observedAtIso,
  readingId,
  by = "tick-7",
  fixture,
}: {
  observedAtIso: string;
  readingId: string;
  by?: string;
  fixture?: string;
}): LiveState<RecordedReading<string>> {
  return {
    fixture,
    observedAtIso,
    phase: "ready",
    stampedByRoute: false,
    value: { by, observedAtIso, readingId, recordedAtIso: observedAtIso, value: "document" },
  };
}

/** The ledger's answer when it holds no reading of the producer yet. */
const NOT_RECORDED: LiveState<RecordedReading<string>> = {
  fixture: undefined,
  observedAtIso: "2026-11-20T08:00:00.000Z",
  phase: "ready",
  stampedByRoute: true,
  value: { kind: "not-recorded", why: "no reading of handover reconcile yet" },
};

describe("recordedOpeningRefreshPlan", () => {
  it("asks over a reading exactly ten minutes old, and keeps one a millisecond younger", () => {
    const old = readyOf({ observedAtIso: "2026-11-20T07:50:00.000Z", readingId: "r-old" });
    const young = readyOf({ observedAtIso: "2026-11-20T07:50:00.001Z", readingId: "r-young" });
    expect([
      recordedOpeningRefreshPlan({ asked: {}, nowMs: NOW, settled: false, state: old }),
      recordedOpeningRefreshPlan({ asked: {}, nowMs: NOW, settled: false, state: young }),
    ]).toEqual([
      { forReading: "r-old", kind: "ask" },
      { kind: "skip", why: "fresh" },
    ]);
  });

  it("asks over none when the ledger holds no reading yet", () => {
    expect(recordedOpeningRefreshPlan({ asked: {}, nowMs: NOW, settled: false, state: NOT_RECORDED })).toEqual({
      forReading: "none",
      kind: "ask",
    });
  });

  it("never asks twice in one opening", () => {
    const state = readyOf({ observedAtIso: OLD, readingId: "r-old" });
    expect(recordedOpeningRefreshPlan({ asked: {}, nowMs: NOW, settled: true, state })).toEqual({
      kind: "skip",
      why: "settled",
    });
  });
});

describe("viewOpeningRefreshPlan", () => {
  it("takes nothing on a fixture page, even over a live reading carrying no frozen stamp", () => {
    const old = readyOf({ observedAtIso: OLD, readingId: "r-old" });
    expect([
      viewOpeningRefreshPlan({ asked: {}, context: "2026-09-20", nowMs: NOW, settled: false, state: old }),
      viewOpeningRefreshPlan({ asked: {}, context: "2026-09-20", nowMs: NOW, settled: false, state: NOT_RECORDED }),
      viewOpeningRefreshPlan({ asked: {}, context: undefined, nowMs: NOW, settled: false, state: old }),
    ]).toEqual([
      { kind: "skip", why: "fixture" },
      { kind: "skip", why: "fixture" },
      { forReading: "r-old", kind: "ask" },
    ]);
  });
});

describe("pairLeadOpeningRefreshPlan", () => {
  const seats = readyOf({ observedAtIso: YOUNG, readingId: "w-young" });

  /**
   * The lead's plan over one board, off a fixture page unless one is named.
   *
   * @returns the plan
   */
  function leadPlan({
    board,
    state = seats,
    asked = {},
    fixture,
  }: {
    board: LiveState<RecordedReading<string>>;
    state?: LiveState<RecordedReading<string>>;
    asked?: Readonly<Record<string, number>>;
    fixture?: string;
  }): ReturnType<typeof pairLeadOpeningRefreshPlan> {
    return pairLeadOpeningRefreshPlan({ asked, context: { board, fixture }, nowMs: NOW, settled: false, state });
  }

  it("keeps young seats beside a young board one taker recorded", () => {
    expect(leadPlan({ board: readyOf({ observedAtIso: YOUNG, readingId: "r-young" }) })).toEqual({
      kind: "skip",
      why: "fresh",
    });
  });

  it("retakes young seats when the board beside them is old or never recorded, so the board can follow", () => {
    expect([
      leadPlan({ board: readyOf({ observedAtIso: OLD, readingId: "r-old" }) }),
      leadPlan({ board: NOT_RECORDED }),
    ]).toEqual([
      { forReading: "w-young", kind: "ask" },
      { forReading: "w-young", kind: "ask" },
    ]);
  });

  it("retakes young seats beside a young board another taker recorded, which the join would refuse", () => {
    expect(leadPlan({ board: readyOf({ by: "sync-now", observedAtIso: YOUNG, readingId: "r-page" }) })).toEqual({
      forReading: "w-young",
      kind: "ask",
    });
  });

  it("keeps young seats beside a board frozen to a fixture, whose taker is a capture's and never a live one", () => {
    const frozenBoard = readyOf({
      by: "fixture-capture",
      fixture: "capture-1",
      observedAtIso: YOUNG,
      readingId: "r-frozen",
    });
    expect(leadPlan({ board: frozenBoard })).toEqual({ kind: "skip", why: "fresh" });
  });

  it("waits while the board is still loading, rather than deciding on half the pair", () => {
    expect(leadPlan({ board: { phase: "loading" } })).toEqual({ kind: "wait" });
  });

  it("does not ask again over seats the page asked over a minute ago", () => {
    const oldBoard = readyOf({ observedAtIso: OLD, readingId: "r-old" });
    expect(leadPlan({ asked: { "w-young": NOW - 60_000 }, board: oldBoard })).toEqual({
      kind: "skip",
      why: "already-asked",
    });
  });

  it("asks over old seats by their own rule, whatever the board", () => {
    const oldSeats = readyOf({ observedAtIso: OLD, readingId: "w-old" });
    expect(leadPlan({ board: readyOf({ observedAtIso: YOUNG, readingId: "r-young" }), state: oldSeats })).toEqual({
      forReading: "w-old",
      kind: "ask",
    });
  });

  it("takes nothing on a fixture address, even when its capture would not read and the seats carry no stamp", () => {
    const unread: LiveState<RecordedReading<string>> = { phase: "not-measured", why: "fixture not found" };
    expect(leadPlan({ board: NOT_RECORDED, fixture: "missing", state: unread })).toEqual({
      kind: "skip",
      why: "fixture",
    });
  });
});

describe("pairFollowerOpeningRefreshPlan", () => {
  const youngBoard = readyOf({ observedAtIso: YOUNG, readingId: "r-young" });

  it("waits until the seats have decided", () => {
    expect([
      pairFollowerOpeningRefreshPlan({ asked: {}, context: undefined, nowMs: NOW, settled: false, state: youngBoard }),
      pairFollowerOpeningRefreshPlan({ asked: {}, context: "deciding", nowMs: NOW, settled: false, state: youngBoard }),
    ]).toEqual([{ kind: "wait" }, { kind: "wait" }]);
  });

  it("retakes even a young board once the seats were taken, so the pair is one taker's", () => {
    expect(
      pairFollowerOpeningRefreshPlan({ asked: {}, context: "taken", nowMs: NOW, settled: false, state: youngBoard }),
    ).toEqual({ forReading: "r-young", kind: "ask" });
  });

  it("asks over none once the seats were taken and the board was never recorded", () => {
    expect(
      pairFollowerOpeningRefreshPlan({ asked: {}, context: "taken", nowMs: NOW, settled: false, state: NOT_RECORDED }),
    ).toEqual({ forReading: "none", kind: "ask" });
  });

  it("takes nothing beside seats frozen to a fixture, nor a board frozen to one", () => {
    const frozenBoard = readyOf({ fixture: "capture-1", observedAtIso: OLD, readingId: "r-frozen" });
    expect([
      pairFollowerOpeningRefreshPlan({ asked: {}, context: "frozen", nowMs: NOW, settled: false, state: youngBoard }),
      pairFollowerOpeningRefreshPlan({ asked: {}, context: "taken", nowMs: NOW, settled: false, state: frozenBoard }),
    ]).toEqual([
      { kind: "skip", why: "fixture" },
      { kind: "skip", why: "fixture" },
    ]);
  });

  it("never asks on its own once the seats were kept or their take failed, even over a board grown old since", () => {
    // The lead kept young seats beside a young board; the poll then brought an old board another tick recorded. Asking
    // it now would record a board beside seats nobody asked — a second taker, so a join the view refuses.
    const oldBoard = readyOf({ by: "tick-8", observedAtIso: OLD, readingId: "r-old" });
    expect([
      pairFollowerOpeningRefreshPlan({ asked: {}, context: "kept", nowMs: NOW, settled: false, state: oldBoard }),
      pairFollowerOpeningRefreshPlan({ asked: {}, context: "not-taken", nowMs: NOW, settled: false, state: oldBoard }),
      pairFollowerOpeningRefreshPlan({ asked: {}, context: "kept", nowMs: NOW, settled: false, state: NOT_RECORDED }),
    ]).toEqual([
      { kind: "skip", why: "pair-lead-decided" },
      { kind: "skip", why: "pair-lead-decided" },
      { kind: "skip", why: "pair-lead-decided" },
    ]);
  });

  it("waits for a board still loading once the seats were taken, and decides nothing twice", () => {
    expect([
      pairFollowerOpeningRefreshPlan({
        asked: {},
        context: "taken",
        nowMs: NOW,
        settled: false,
        state: { phase: "loading" },
      }),
      pairFollowerOpeningRefreshPlan({ asked: {}, context: "taken", nowMs: NOW, settled: true, state: youngBoard }),
    ]).toEqual([{ kind: "wait" }, { kind: "skip", why: "settled" }]);
  });

  it("does not ask again over a board the page asked over a minute ago", () => {
    const asked = { "r-young": NOW - 60_000 };
    expect(
      pairFollowerOpeningRefreshPlan({ asked, context: "taken", nowMs: NOW, settled: false, state: youngBoard }),
    ).toEqual({ kind: "skip", why: "already-asked" });
  });
});
