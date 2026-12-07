/*
 * A live tile's state off one arrival. A reading handed over provisional (a saved one from an earlier console
 * process, or a channel's last answer while a read is under way) that the tile's own reader rejects is no head start:
 * it draws loading until that read lands, never a failure the read under way may be about to disprove.
 */
import { describe, expect, it } from "vitest";

import { type Arrival, stateOf } from "../../components/live/useLiveWire";

/** A reader that reads only `{ count: number }`. */
const readCount: (payload: unknown) => number | undefined = (payload) => {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }
  const count = (payload as { count?: unknown }).count;
  if (typeof count !== "number") {
    return undefined;
  }
  return count;
};

const OBSERVED = "2026-11-29T03:00:00.000Z";

/**
 * An arrival whose route answered ok with this payload.
 *
 * @returns the arrival
 */
function answered({ payload }: { payload: unknown }): Arrival {
  return { kind: "wire", wire: { observedAtIso: OBSERVED, ok: true, payload } };
}

describe("stateOf", () => {
  it("draws loading for a provisional reading the tile's reader rejects", () => {
    const state = stateOf({
      arrival: answered({ payload: { total: 3 } }),
      provisional: true,
      read: readCount,
      slug: "slack-steers",
    });
    expect(state).toEqual({ phase: "loading" });
  });

  it("says the shape was unreadable when a read itself delivered it", () => {
    const state = stateOf({
      arrival: answered({ payload: { total: 3 } }),
      provisional: false,
      read: readCount,
      slug: "slack-steers",
    });
    expect(state).toEqual({ phase: "not-measured", why: "slack-steers answered in a shape this tile does not read" });
  });

  it("draws a readable provisional reading marked refreshing", () => {
    const state = stateOf({
      arrival: answered({ payload: { count: 3 } }),
      provisional: true,
      read: readCount,
      slug: "slack-steers",
    });
    expect(state).toEqual({
      fixture: undefined,
      observedAtIso: OBSERVED,
      phase: "ready",
      refreshing: true,
      stampedByRoute: false,
      value: 3,
    });
  });

  it("keeps a provisional route failure as the failure it named", () => {
    const state = stateOf({
      arrival: { kind: "wire", wire: { notMeasured: "profile steers timed out", observedAtIso: OBSERVED, ok: false } },
      provisional: true,
      read: readCount,
      slug: "slack-steers",
    });
    expect(state).toEqual({ phase: "not-measured", why: "profile steers timed out" });
  });
});
