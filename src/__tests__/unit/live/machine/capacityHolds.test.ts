/**
 * `holdReasons` directly: the disk floor's clause and where it sits among the other holds, and `diskFloorFor`, the
 * reading's own seat hold behind it; and `./cpuLoadHold.ts`'s load rule. The whole report around them is
 * `capacity/`'s.
 */
import { describe, expect, it } from "vitest";

import { diskFloorFor, holdReasons, NEXT_SEAT_TREES, SEAT_TREE_GB } from "../../../../live/machine/capacityHolds.js";
import { cpuLoadHolding, IDLE_HOLD_FLOOR_PCT, loadHoldFor } from "../../../../live/machine/cpuLoadHold.js";
import type { DiskReading } from "../../../../live/machine/diskFootprint.js";
import { resolveDiskLimits } from "../../../../live/machine/diskLimits.js";
import { DEFAULT_RECENT_BOOTS_HOLD } from "../../../../live/machine/recentBoots.js";

import { NO_LIMITS, ownerLimits } from "./diskLimitsFixture.js";

/** The 994.6 GB volume these cases were measured on, whose calculated hold is 40 GB. */
const TOTAL_KIB = 971_298_980;

/** 38964843 KiB x 1024 B = 39,899,999,232 B, which every surface prints as 39.9 GB — a hair under the 40 GB floor. */
const JUST_UNDER_FLOOR_KIB = 38_964_843;

/** Exactly 40 GB in 1 KiB blocks: 40e9 / 1024. */
const AT_FLOOR_KIB = 39_062_500;

/**
 * 256347656 KiB x 1024 B = 262,499,999,744 B, printed as 262.5 GB: the free space `machine capacity` read while
 * the old per-live-session floor held 53 sessions at 308 GB.
 */
const HELD_AT_262_GB_KIB = 256_347_656;

/** 150 GB in 1 KiB blocks: the free space Finder showed on the 85%-full volume the owner read held. */
const HIS_150_GB_KIB = 146_484_375;

/** A disk reading whose volume has the stated free blocks, with the limits calculated from that volume. */
const diskWith = ({ availableKib }: { availableKib: number }): DiskReading => {
  const volume = { availableKib, totalKib: TOTAL_KIB, usedPct: 85 };
  return {
    limits: resolveDiskLimits({ setting: { kind: "absent" }, volume }),
    pruneChance: { gap: "no-threshold-launch", kind: "not-witnessed" },
    registeredTotal: 12,
    repos: [],
    volume,
  };
};

/** The calculated hold's clause on that volume. */
const CALCULATED_WHY =
  "room for a 5.6 GB seat tree each for the 6-seat boots burst and the next (39.2 GB, within 8% of this 994.6 GB volume), rounded up";

/** Every input but the disk, each one quiet, so a clause can only come from the disk floor or the load. */
const QUIET = {
  boots: { boots: [], hold: 6, windowSeconds: 180 },
  compressor: undefined,
  fleet: { cpuAttributed: true, orphanCount: 0, orphanCpuPct: 0, orphans: [], sessions: [] },
  hookStallHoldSeconds: 120,
  idlePct: undefined,
  loadHold: 45,
  segmentsHoldPct: 40,
  swapfileCount: undefined,
  swapfileHoldCount: 12,
};

describe("diskFloorFor", () => {
  it("sizes a seat tree at the largest one measured, and a burst at the boots hold", () => {
    expect(SEAT_TREE_GB).toBe(5.6);
    expect(DEFAULT_RECENT_BOOTS_HOLD).toBe(6);
  });

  it("is the 40 GB hold calculated from the volume, with the clause that says how", () => {
    expect(diskFloorFor({ disk: diskWith({ availableKib: 1 }) })).toStrictEqual({ gb: 40, why: CALCULATED_WHY });
  });

  it("still holds a tree each for the boots burst and the next — 7 trees, 39.2 GB — or its why would be false", () => {
    const floor = diskFloorFor({ disk: diskWith({ availableKib: 1 }) })!;
    expect((DEFAULT_RECENT_BOOTS_HOLD + NEXT_SEAT_TREES) * SEAT_TREE_GB).toBeLessThanOrEqual(floor.gb);
  });

  it("takes the owner's setting over the calculated one", () => {
    const disk = { ...diskWith({ availableKib: 1 }), limits: ownerLimits({ holdGb: 10, reclaimGb: 20 }) };
    expect(diskFloorFor({ disk })).toStrictEqual({
      gb: 10,
      why: "the owner's setting (slopweaver machine disk-limits)",
    });
  });

  it("has no floor for a reading that resolved no disk limits, or no reading", () => {
    expect(diskFloorFor({ disk: { ...diskWith({ availableKib: 1 }), limits: NO_LIMITS } })).toBe(undefined);
    expect(diskFloorFor({ disk: undefined })).toBe(undefined);
  });
});

describe("holdReasons — the disk floor", () => {
  it("holds on disk a hair under the floor, naming both numbers, the derivation and the remedy", () => {
    expect(
      holdReasons({ ...QUIET, disk: diskWith({ availableKib: JUST_UNDER_FLOOR_KIB }), load: undefined }),
    ).toStrictEqual([
      {
        subject: "disk",
        text: `disk 39.9 GB free (df, Finder shows at least this), hold below 40 GB — ${CALCULATED_WHY}; run slopweaver worktree prune --apply`,
      },
    ]);
  });

  it("does not hold an 85%-full volume with 150 GB free — a reading that is no reason to hold", () => {
    expect(holdReasons({ ...QUIET, disk: diskWith({ availableKib: HIS_150_GB_KIB }), load: undefined })).toStrictEqual(
      [],
    );
  });

  it("does not hold 262.5 GB free, which the per-live-session floor held at 308 GB", () => {
    expect(
      holdReasons({ ...QUIET, disk: diskWith({ availableKib: HELD_AT_262_GB_KIB }), load: undefined }),
    ).toStrictEqual([]);
  });

  it("does not hold at exactly the floor", () => {
    expect(holdReasons({ ...QUIET, disk: diskWith({ availableKib: AT_FLOOR_KIB }), load: undefined })).toStrictEqual(
      [],
    );
  });

  it("does not hold one KiB under the floor, which every surface prints as 40.0 GB free", () => {
    expect(
      holdReasons({ ...QUIET, disk: diskWith({ availableKib: AT_FLOOR_KIB - 1 }), load: undefined }),
    ).toStrictEqual([]);
  });

  it("does not hold when the disk or its volume was not read", () => {
    const unreadVolume: DiskReading = {
      limits: NO_LIMITS,
      pruneChance: { gap: "no-threshold-launch", kind: "not-witnessed" },
      registeredTotal: undefined,
      repos: [],
      volume: undefined,
    };

    expect(holdReasons({ ...QUIET, disk: undefined, load: undefined })).toStrictEqual([]);
    expect(holdReasons({ ...QUIET, disk: unreadVolume, load: undefined })).toStrictEqual([]);
  });

  it("puts the disk clause after a cpu one", () => {
    const subjects = holdReasons({
      ...QUIET,
      disk: diskWith({ availableKib: JUST_UNDER_FLOOR_KIB }),
      load: { load1: 46, load15: 46, load5: 46 },
    }).map((reason) => reason.subject);

    expect(subjects).toStrictEqual(["cpu", "disk"]);
  });
});

describe("cpuLoadHolding", () => {
  it("opens with the 20% floor and the 45 hold", () => {
    expect(IDLE_HOLD_FLOOR_PCT).toBe(20);
    expect(loadHoldFor({ cores: 15 })).toBe(45);
  });

  it.each([
    { expected: false, idlePct: undefined, label: "below the hold, idle unread", load1: 44.99 },
    { expected: false, idlePct: 5, label: "below the hold, however busy", load1: 44.99 },
    { expected: false, idlePct: 40, label: "at the hold with 40% idle", load1: 45 },
    { expected: true, idlePct: 19.9, label: "at the hold with 19.9% idle", load1: 45 },
    { expected: true, idlePct: 19.96, label: "over the hold at top's two-place 19.96% idle", load1: 46.5 },
    { expected: false, idlePct: 20, label: "at the hold with idle exactly at the floor", load1: 45 },
    { expected: true, idlePct: undefined, label: "at the hold with idle unread, so load judges alone", load1: 45 },
    { expected: true, idlePct: 3, label: "far over the hold at 3% idle", load1: 146 },
    { expected: false, idlePct: 60, label: "far over the hold at 60% idle", load1: 146 },
    { expected: false, idlePct: 3, label: "load unread", load1: undefined },
  ])("$label -> $expected", ({ expected, idlePct, load1 }) => {
    expect(cpuLoadHolding({ idlePct, load1, loadHold: 45 })).toBe(expected);
  });
});

describe("holdReasons — the cpu clause", () => {
  const OVER_LOAD = { load: { load1: 46.5, load15: 46.5, load5: 46.5 } };

  it("names the measured idle against its floor when the load holds under 20% idle", () => {
    expect(holdReasons({ ...QUIET, ...OVER_LOAD, disk: undefined, idlePct: 3 })).toStrictEqual([
      { subject: "cpu", text: "1-min load 46.5, hold at 45, 3% idle, under the 20% floor" },
    ]);
  });

  it("says idle went unmeasured, so load judged alone, when no idle was read", () => {
    expect(holdReasons({ ...QUIET, ...OVER_LOAD, disk: undefined, idlePct: undefined })).toStrictEqual([
      { subject: "cpu", text: "1-min load 46.5, hold at 45, idle unmeasured, so load judged alone" },
    ]);
  });

  it("holds nothing on the same load at 40% idle", () => {
    expect(holdReasons({ ...QUIET, ...OVER_LOAD, disk: undefined, idlePct: 40 })).toStrictEqual([]);
  });
});
