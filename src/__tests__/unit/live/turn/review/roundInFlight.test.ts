/**
 * `reviewRoundInFlight` — the one spelling of "a reviewer may still be working on this ask", read by the lease
 * posture, the sweep, the watch line and the open verb's refusal.
 */
import { describe, expect, it } from "vitest";

import { reviewRoundInFlight } from "../../../../../live/turn/reviewRoundInFlight.js";

const RELEASED = { releasedAt: "2026-08-25T00:30:00.000Z" };
const OPEN = { releasedAt: undefined };

describe("reviewRoundInFlight", () => {
  it("is in flight while unreleased and the recorded reviewer's own verdict is not written", () => {
    expect(reviewRoundInFlight({ record: OPEN, verdictRead: { kind: "absent" } })).toBe(true);
    expect(reviewRoundInFlight({ record: OPEN, verdictRead: { kind: "invalid" } })).toBe(true);
    expect(reviewRoundInFlight({ record: OPEN, verdictRead: { kind: "superseded" } })).toBe(true);
  });

  it("is done once its own verdict is written, released or not", () => {
    expect(reviewRoundInFlight({ record: OPEN, verdictRead: { kind: "present" } })).toBe(false);
    expect(reviewRoundInFlight({ record: RELEASED, verdictRead: { kind: "present" } })).toBe(false);
  });

  it("is done once released, whatever the verdict file says", () => {
    expect(reviewRoundInFlight({ record: RELEASED, verdictRead: { kind: "absent" } })).toBe(false);
    expect(reviewRoundInFlight({ record: RELEASED, verdictRead: { kind: "superseded" } })).toBe(false);
  });
});
