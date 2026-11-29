import { describe, expect, it } from "vitest";

import { FLEET_NOW_OPENING_ORDER } from "../../components/live/fleetNowOpeningOrder";
import {
  fillLiveReadSlots,
  type LiveReadPriority,
  type LiveReadQueue,
  liveReadOrder,
  nextLiveReadWaiter,
  openLiveReadQueue,
  queueLiveRead,
  releaseLiveRead,
} from "../../lib/liveSlots";

/**
 * Queue one read with its line and opening order, WITHOUT giving out a slot, so several reads asked in one turn are
 * weighed together by the fill that follows.
 */
function enqueue({
  granted,
  label,
  line,
  openingOrder,
  queue,
}: {
  granted: string[];
  label: string;
  line: LiveReadPriority;
  openingOrder: number | undefined;
  queue: LiveReadQueue;
}): void {
  queueLiveRead({ grant: () => granted.push(label), order: () => ({ line, openingOrder }), queue });
}

/**
 * Release one slot `times` times over.
 */
function releaseTimes({ queue, times }: { queue: LiveReadQueue; times: number }): void {
  for (let index = 0; index < times; index += 1) {
    releaseLiveRead({ queue });
  }
}

/** Fleet Now's first reads in the order React's mount effects ask for them: the machine series child first. */
const FLEET_MOUNT_ORDER = [
  "machine-series",
  "watch-reading",
  "reconcile-reading",
  "board",
  "wake-reading",
  "capacity-reading",
  "ceiling-reading",
  "burn-reading",
  "why-reading",
  "fleet-history",
  "listener-reading",
] as const;

describe("a page's first reads in the order it declared", () => {
  it("grants nothing until the slots are filled, then the three lowest opening orders, whatever order they asked in", () => {
    const queue = openLiveReadQueue({ limit: 3 });
    const granted: string[] = [];
    for (const slug of FLEET_MOUNT_ORDER) {
      enqueue({ granted, label: slug, line: "primary", openingOrder: FLEET_NOW_OPENING_ORDER[slug], queue });
    }
    expect(granted).toEqual([]);
    expect(queue.inUse).toBe(0);
    fillLiveReadSlots({ queue });
    expect(granted).toEqual(["watch-reading", "capacity-reading", "ceiling-reading"]);
    expect(queue.inUse).toBe(3);
    expect(queue.waiting.length).toBe(8);
  });

  it("hands every returned slot to the next opening order until the page's first reads have all gone", () => {
    const queue = openLiveReadQueue({ limit: 3 });
    const granted: string[] = [];
    for (const slug of FLEET_MOUNT_ORDER) {
      enqueue({ granted, label: slug, line: "primary", openingOrder: FLEET_NOW_OPENING_ORDER[slug], queue });
    }
    fillLiveReadSlots({ queue });
    releaseTimes({ queue, times: 11 });
    expect(granted).toEqual([
      "watch-reading",
      "capacity-reading",
      "ceiling-reading",
      "listener-reading",
      "reconcile-reading",
      "board",
      "wake-reading",
      "burn-reading",
      "why-reading",
      "fleet-history",
      "machine-series",
    ]);
    expect(queue.inUse).toBe(0);
    expect(queue.waiting).toEqual([]);
  });

  it("breaks a tie first come first served, and grants every unranked primary read after the ranked ones, oldest first", () => {
    const queue = openLiveReadQueue({ limit: 1 });
    const granted: string[] = [];
    enqueue({ granted, label: "unranked-1", line: "primary", openingOrder: undefined, queue });
    enqueue({ granted, label: "two", line: "primary", openingOrder: 2, queue });
    enqueue({ granted, label: "one-a", line: "primary", openingOrder: 1, queue });
    enqueue({ granted, label: "one-b", line: "primary", openingOrder: 1, queue });
    enqueue({ granted, label: "unranked-2", line: "primary", openingOrder: undefined, queue });
    fillLiveReadSlots({ queue });
    releaseTimes({ queue, times: 4 });
    expect(granted).toEqual(["one-a", "one-b", "two", "unranked-1", "unranked-2"]);
  });

  it("puts every primary read, ranked or not, ahead of a foreground read that asked first", () => {
    const queue = openLiveReadQueue({ limit: 1 });
    const granted: string[] = [];
    enqueue({ granted, label: "badge", line: "foreground", openingOrder: undefined, queue });
    enqueue({ granted, label: "unranked", line: "primary", openingOrder: undefined, queue });
    enqueue({ granted, label: "ranked", line: "primary", openingOrder: 0, queue });
    fillLiveReadSlots({ queue });
    releaseTimes({ queue, times: 2 });
    expect(granted).toEqual(["ranked", "unranked", "badge"]);
  });

  it("keeps a waiting poll's one grant in every `limit + 1`, counting ranked primary grants as going ahead of it", () => {
    const queue = openLiveReadQueue({ limit: 3 });
    const granted: string[] = [];
    for (const label of ["h1", "h2", "h3"]) {
      enqueue({ granted, label, line: "poll", openingOrder: undefined, queue });
    }
    fillLiveReadSlots({ queue });
    enqueue({ granted, label: "tick", line: "poll", openingOrder: undefined, queue });
    for (const [label, openingOrder] of [
      ["r3", 3],
      ["r2", 2],
      ["r1", 1],
      ["r0", 0],
    ] as const) {
      enqueue({ granted, label, line: "primary", openingOrder, queue });
    }
    releaseTimes({ queue, times: 4 });
    expect(granted.slice(3)).toEqual(["r0", "r1", "r2", "tick"]);
    expect(queue.aheadGrantsWhilePollWaited).toBe(0);
    releaseLiveRead({ queue });
    expect(granted.slice(3)).toEqual(["r0", "r1", "r2", "tick", "r3"]);
  });

  it("fills a free slot left by a release with nobody waiting the moment a later fill runs, and never past the limit", () => {
    const queue = openLiveReadQueue({ limit: 2 });
    const granted: string[] = [];
    enqueue({ granted, label: "a", line: "primary", openingOrder: 0, queue });
    fillLiveReadSlots({ queue });
    releaseLiveRead({ queue });
    expect(queue.inUse).toBe(0);
    for (const label of ["b", "c", "d"]) {
      enqueue({ granted, label, line: "foreground", openingOrder: undefined, queue });
    }
    fillLiveReadSlots({ queue });
    fillLiveReadSlots({ queue });
    expect(granted).toEqual(["a", "b", "c"]);
    expect(queue.inUse).toBe(2);
    expect(queue.waiting.length).toBe(1);
  });

  it("re-reads a waiting read's standing each time a slot is given out, so a page joining a channel moves its read up", () => {
    const queue = openLiveReadQueue({ limit: 1 });
    const granted: string[] = [];
    let pageJoined = false;
    enqueue({ granted, label: "held", line: "foreground", openingOrder: undefined, queue });
    fillLiveReadSlots({ queue });
    enqueue({ granted, label: "page-unranked", line: "primary", openingOrder: undefined, queue });
    queueLiveRead({
      grant: () => granted.push("shared"),
      order: () => {
        if (pageJoined) {
          return { line: "primary", openingOrder: 0 };
        }
        return { line: "foreground", openingOrder: undefined };
      },
      queue,
    });
    pageJoined = true;
    releaseLiveRead({ queue });
    expect(granted).toEqual(["held", "shared"]);
  });
});

describe("which waiting read a slot goes to, by opening order", () => {
  it("names the lowest opening order among the primary reads, the oldest of a tie", () => {
    const orders = [
      { line: "primary", openingOrder: 4 },
      { line: "primary", openingOrder: undefined },
      { line: "primary", openingOrder: 1 },
      { line: "primary", openingOrder: 1 },
    ] as const;
    expect(nextLiveReadWaiter({ aheadGrantsWhilePollWaited: 0, limit: 3, orders })).toBe(2);
  });

  it("ignores an opening order on a foreground or poll read, keeping each of those lines first come first served", () => {
    const foreground = [
      { line: "foreground", openingOrder: 5 },
      { line: "foreground", openingOrder: 0 },
    ] as const;
    expect(nextLiveReadWaiter({ aheadGrantsWhilePollWaited: 0, limit: 3, orders: foreground })).toBe(0);
    const polls = [
      { line: "poll", openingOrder: 5 },
      { line: "poll", openingOrder: 0 },
    ] as const;
    expect(nextLiveReadWaiter({ aheadGrantsWhilePollWaited: 0, limit: 3, orders: polls })).toBe(0);
  });
});

describe("where a live read stands", () => {
  it("ranks a page channel's first read by the opening order its page readers declared", () => {
    expect(liveReadOrder({ cause: "mount", hasCurrentReading: false, openingOrder: 2, scope: "page" })).toEqual({
      line: "primary",
      openingOrder: 2,
    });
  });

  it("leaves a page channel's first read unranked when no page reader declared an order", () => {
    expect(liveReadOrder({ cause: "mount", hasCurrentReading: false, openingOrder: undefined, scope: "page" })).toEqual(
      { line: "primary", openingOrder: undefined },
    );
  });

  it("never ranks a shell channel's first read, whatever was declared", () => {
    expect(liveReadOrder({ cause: "mount", hasCurrentReading: false, openingOrder: 0, scope: "shell" })).toEqual({
      line: "foreground",
      openingOrder: undefined,
    });
  });

  it("never ranks a press, a retry, a catch-up or a tick, so a failing channel cannot hold the head of the line", () => {
    const page = { hasCurrentReading: false, openingOrder: 0, scope: "page" } as const;
    expect(liveReadOrder({ ...page, cause: "press" })).toEqual({ line: "primary", openingOrder: undefined });
    expect(liveReadOrder({ ...page, cause: "retry" })).toEqual({ line: "primary", openingOrder: undefined });
    expect(liveReadOrder({ ...page, cause: "catch-up" })).toEqual({ line: "primary", openingOrder: undefined });
    expect(liveReadOrder({ ...page, cause: "poll" })).toEqual({ line: "primary", openingOrder: undefined });
  });

  it("keeps a page channel's read over a current reading in the poll line, unranked, whatever was declared", () => {
    expect(liveReadOrder({ cause: "mount", hasCurrentReading: true, openingOrder: 0, scope: "page" })).toEqual({
      line: "poll",
      openingOrder: undefined,
    });
    expect(liveReadOrder({ cause: "poll", hasCurrentReading: true, openingOrder: 0, scope: "page" })).toEqual({
      line: "poll",
      openingOrder: undefined,
    });
  });
});
