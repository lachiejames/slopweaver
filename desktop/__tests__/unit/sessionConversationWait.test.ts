/*
 * The Messenger long-poll's release rules, over a hand-driven clock: a waiter is released by a wake for its own
 * session or by its own timer, exactly once, and a wake clears the timer it held.
 */
import { describe, expect, it } from "vitest";

import { makeConversationWaiters } from "../../src/sessionConversationWait";

interface HandClock {
  readonly live: Map<number, { ms: number; fire: () => void }>;
  readonly fireAll: () => void;
  readonly setTimer: (options: { ms: number; fire: () => void }) => number;
  readonly clearTimer: (timer: number) => void;
}

/** A clock the test fires by hand: each timer is a numbered entry, live until it fires or is cleared. */
function handClock(): HandClock {
  const live = new Map<number, { ms: number; fire: () => void }>();
  let next = 0;
  return {
    clearTimer: (timer) => {
      live.delete(timer);
    },
    fireAll: () => {
      for (const [timer, entry] of live) {
        live.delete(timer);
        entry.fire();
      }
    },
    live,
    setTimer: ({ ms, fire }) => {
      next += 1;
      live.set(next, { fire, ms });
      return next;
    },
  };
}

describe("makeConversationWaiters", () => {
  it("releases every read waiting on a session when it is woken, and clears their timers", async () => {
    const clock = handClock();
    const waiters = makeConversationWaiters(clock);
    const released: string[] = [];
    const first = waiters.wait({ sessionId: "s1", waitMs: 25_000 }).then(() => released.push("first"));
    const other = waiters.wait({ sessionId: "s2", waitMs: 25_000 }).then(() => released.push("other"));
    expect([waiters.waiting({ sessionId: "s1" }), [...clock.live.values()].map((entry) => entry.ms)]).toEqual([
      1,
      [25_000, 25_000],
    ]);
    waiters.wake({ sessionId: "s1" });
    await first;
    expect(released).toEqual(["first"]);
    expect([waiters.waiting({ sessionId: "s1" }), waiters.waiting({ sessionId: "s2" }), clock.live.size]).toEqual([
      0, 1, 1,
    ]);
    clock.fireAll();
    await other;
    expect(released).toEqual(["first", "other"]);
    expect(waiters.waiting({ sessionId: "s2" })).toBe(0);
  });

  it("releases a read whose wait runs out, and a later wake finds nothing to release", async () => {
    const clock = handClock();
    const waiters = makeConversationWaiters(clock);
    const read = waiters.wait({ sessionId: "s1", waitMs: 10 });
    clock.fireAll();
    await read;
    waiters.wake({ sessionId: "s1" });
    expect([waiters.waiting({ sessionId: "s1" }), clock.live.size]).toEqual([0, 0]);
  });
});
