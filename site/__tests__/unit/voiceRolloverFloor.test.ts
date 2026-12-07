/*
 * The floor a held rollover is judged at, read off the page's folded activity (`rolloverFloorOf`,
 * `site/lib/voiceRolloverFloor.ts`): a lone running turn holds it as work in flight, and only a context-urgent ask at
 * urgent names that turn to carry.
 */
import { describe, expect, it } from "vitest";

import { WORK_IN_FLIGHT_HOLD } from "../../lib/callRolloverFloor";
import { foldActivity, NO_ACTIVITY } from "../../lib/voiceActivity";
import { rolloverFloorOf } from "../../lib/voiceRolloverFloor";

/** One Codex turn started at one second and running alone. */
const RUNNING = foldActivity({
  activity: NO_ACTIVITY,
  input: { kind: "codex-turn", phase: "started", turnId: "t-1" },
  nowMs: 1_000,
});

describe("rolloverFloorOf", () => {
  it("names the lone turn to carry only for a context-urgent ask at urgent, holding on the work either way", () => {
    const at = (stage: { contextUrgent: boolean; urgency: "calm" | "urgent" | "last" }) =>
      rolloverFloorOf({
        activity: RUNNING,
        inFlight: 1,
        nowMs: 60_000,
        stage: { ...stage, remainingMs: undefined },
        unwrittenSinceMs: undefined,
      });
    expect([at({ contextUrgent: true, urgency: "urgent" }), at({ contextUrgent: false, urgency: "urgent" })]).toEqual([
      { carryTurnId: "t-1", hold: WORK_IN_FLIGHT_HOLD },
      { carryTurnId: undefined, hold: WORK_IN_FLIGHT_HOLD },
    ]);
  });

  it("holds nothing and carries nothing once no work is in flight", () => {
    expect(
      rolloverFloorOf({
        activity: NO_ACTIVITY,
        inFlight: 0,
        nowMs: 60_000,
        stage: { contextUrgent: true, remainingMs: undefined, urgency: "urgent" },
        unwrittenSinceMs: undefined,
      }),
    ).toEqual({ carryTurnId: undefined, hold: undefined });
  });
});
