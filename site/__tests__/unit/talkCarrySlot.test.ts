/**
 * The one slot a carried turn waits in for the successor (`site/lib/talkCarrySlot.ts`): a rollover or a reconnect takes
 * it once its call opened, the owner's own press clears it, and it expires.
 */
import { afterEach, describe, expect, it } from "vitest";

import { CARRY_TTL_MS, type CarrySlot, carryFor, holdCarry, peekCarry, takeCarry } from "../../lib/talkCarrySlot";

const SLOT: CarrySlot = { atMs: 1_000, carried: { texts: ["read the briefing"], turnId: "t-1" }, fromCallId: "c-1" };

afterEach(() => {
  // Empties the process-global slot: a fresh press clears whatever a test held.
  peekCarry({ mode: "fresh", nowMs: 0 });
});

describe("carryFor", () => {
  it("is a rollover's or a reconnect's inside its window, and never the owner's own press", () => {
    expect([
      carryFor({ mode: "rollover", nowMs: 1_000 + CARRY_TTL_MS, slot: SLOT }),
      carryFor({ mode: "reconnect", nowMs: 1_000, slot: SLOT }),
      carryFor({ mode: "fresh", nowMs: 1_000, slot: SLOT }),
      carryFor({ mode: "rollover", nowMs: 1_001 + CARRY_TTL_MS, slot: SLOT }),
      carryFor({ mode: "rollover", nowMs: 1_000, slot: undefined }),
    ]).toEqual([SLOT, SLOT, undefined, undefined, undefined]);
  });
});

describe("the carry slot", () => {
  it("is left in place by a peek, and taken once by the mint that peeked it", () => {
    holdCarry({ slot: SLOT });
    const peeked = peekCarry({ mode: "rollover", nowMs: 2_000 })!;
    expect([peekCarry({ mode: "reconnect", nowMs: 2_000 }), takeCarry({ peeked }), takeCarry({ peeked })]).toEqual([
      SLOT,
      SLOT,
      undefined,
    ]);
  });

  it("is not taken by a mint whose peek another claim replaced since", () => {
    holdCarry({ slot: SLOT });
    const peeked = peekCarry({ mode: "rollover", nowMs: 2_000 })!;
    const newer = { ...SLOT, carried: { texts: ["newer"], turnId: "t-2" } };
    holdCarry({ slot: newer });
    expect([takeCarry({ peeked }), peekCarry({ mode: "rollover", nowMs: 2_000 })]).toEqual([undefined, newer]);
  });

  it("is cleared by the owner's own press and by a peek past its window", () => {
    holdCarry({ slot: SLOT });
    const fresh = peekCarry({ mode: "fresh", nowMs: 2_000 });
    holdCarry({ slot: SLOT });
    const late = peekCarry({ mode: "rollover", nowMs: 1_001 + CARRY_TTL_MS });
    expect([fresh, late, peekCarry({ mode: "rollover", nowMs: 2_000 })]).toEqual([undefined, undefined, undefined]);
  });
});
