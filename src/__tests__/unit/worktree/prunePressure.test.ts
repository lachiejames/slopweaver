import { describe, expect, it } from "vitest";

import { calculatedDiskLimits } from "../../../live/machine/diskLimits.js";
import { worktreePruneFloorGb } from "../../../worktree/pruneFloor.js";
import { diskPressureFrom, pressureCheckSayingWhy, pressureReclaimPolicy } from "../../../worktree/prunePressure.js";
import { THIS_MACHINE_TOTAL_KIB } from "../live/machine/diskLimitsFixture.js";

/** GB (decimal) in KiB, as `df -k` reports it. */
const gbInKib = ({ gb }: { gb: number }): number => (gb * 1_000_000_000) / 1024;

/** The measured 494.4 GB volume with `gb` free. */
const volumeWith = ({ gb }: { gb: number }) => ({
  availableKib: gbInKib({ gb }),
  totalKib: THIS_MACHINE_TOTAL_KIB,
  usedPct: 90,
});

describe("pressureReclaimPolicy", () => {
  it("drops dependencies on a routine apply", () => {
    expect(pressureReclaimPolicy({ diskPressure: false, mergedOnly: false })).toEqual({ runDepsPass: true });
  });

  it("never drops dependencies on a routine merged-only apply", () => {
    expect(pressureReclaimPolicy({ diskPressure: false, mergedOnly: true })).toEqual({ runDepsPass: false });
  });

  it("under disk pressure skips the hardlink-only dependency drop", () => {
    expect(pressureReclaimPolicy({ diskPressure: true, mergedOnly: false })).toEqual({ runDepsPass: false });
  });
});

describe("worktreePruneFloorGb", () => {
  it("is the calculated reclaim floor, above the seat hold, on the measured volume", () => {
    expect(worktreePruneFloorGb({ limits: calculatedDiskLimits({ totalKib: THIS_MACHINE_TOTAL_KIB }) })).toBe(75);
  });

  it("never sits under the seat hold, whatever the limits say", () => {
    const limits = { ...calculatedDiskLimits({ totalKib: THIS_MACHINE_TOTAL_KIB }), holdGb: 90 };
    expect(worktreePruneFloorGb({ limits })).toBe(90);
  });
});

describe("diskPressureFrom", () => {
  it("reads 59.6 GB free as pressure under the calculated 75 GB floor", () => {
    expect(diskPressureFrom({ setting: { kind: "absent" }, volume: volumeWith({ gb: 59.6 }) })).toStrictEqual({
      noLimitsWhy: undefined,
      pressure: true,
    });
  });

  it("reads 99.9 GB free as routine on this volume, and as pressure under the owner's 100 GB setting", () => {
    expect(diskPressureFrom({ setting: { kind: "absent" }, volume: volumeWith({ gb: 99.9 }) }).pressure).toBe(false);
    const setting = {
      kind: "present" as const,
      setting: { holdGb: 40, reclaimGb: 100, version: 1 as const, volumeTotalKib: THIS_MACHINE_TOTAL_KIB },
    };
    expect(diskPressureFrom({ setting, volume: volumeWith({ gb: 99.9 }) }).pressure).toBe(true);
  });

  it("reads an unreadable volume as routine, the safe side, and says why", () => {
    expect(diskPressureFrom({ setting: { kind: "absent" }, volume: undefined })).toStrictEqual({
      noLimitsWhy: "the state home's volume could not be read with df, so no disk limit is judged",
      pressure: false,
    });
  });

  it("reads a setting that will not read as routine, never against calculated limits, and says why", () => {
    expect(
      diskPressureFrom({ setting: { kind: "unreadable", message: "malformed" }, volume: volumeWith({ gb: 10 }) }),
    ).toStrictEqual({
      noLimitsWhy:
        "malformed — no disk limit is judged until it reads; slopweaver machine disk-limits clear removes it",
      pressure: false,
    });
  });

  it("reads exactly the floor as routine", () => {
    expect(diskPressureFrom({ setting: { kind: "absent" }, volume: volumeWith({ gb: 75 }) }).pressure).toBe(false);
  });
});

describe("pressureCheckSayingWhy", () => {
  it("says each distinct no-limits reason once, however often the apply re-reads, and passes the pressure through", () => {
    const readings = [
      { noLimitsWhy: "A", pressure: false },
      { noLimitsWhy: "A", pressure: false },
      { noLimitsWhy: undefined, pressure: true },
      { noLimitsWhy: "B", pressure: false },
    ];
    const warned: string[] = [];
    let next = 0;
    const check = pressureCheckSayingWhy({
      read: () => readings[next++]!,
      warn: (line) => {
        warned.push(line);
      },
    });
    expect([check(), check(), check(), check()]).toStrictEqual([false, false, true, false]);
    expect(warned).toStrictEqual([
      "worktree prune: routine pacing, no disk pressure judged — A",
      "worktree prune: routine pacing, no disk pressure judged — B",
    ]);
  });
});
