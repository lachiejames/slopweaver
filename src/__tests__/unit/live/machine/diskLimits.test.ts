/**
 * `diskLimits.ts`: both limits calculated from the volume's size, the owner's setting applied only on the volume it
 * was made on, and every malformed setting refused by name.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";

import {
  calculatedDiskLimits,
  checkLimitPair,
  diskLimitsFor,
  parseDiskLimitSetting,
  resolveDiskLimits,
  sameVolume,
  seatBurstGb,
} from "../../../../live/machine/diskLimits.js";

/** The `df -k` total of the measured 500 GB machine's data volume. */
const THIS_MACHINE_KIB = 482_797_652;

/** KiB for a volume of `gb` decimal GB. */
const kibFor = ({ gb }: { gb: number }): number => Math.round((gb * 1_000_000_000) / 1024);

const volumeOf = ({ totalKib }: { totalKib: number }) => ({ availableKib: 1, totalKib, usedPct: 99 });

describe("calculatedDiskLimits", () => {
  it("derives a 40 GB hold and a 75 GB reclaim floor on the measured 494.4 GB volume", () => {
    const limits = calculatedDiskLimits({ totalKib: THIS_MACHINE_KIB });
    expect([limits.volumeGb, limits.holdGb, limits.reclaimGb, limits.source]).toStrictEqual([
      494.4,
      40,
      75,
      "calculated",
    ]);
    expect(limits.holdWhy).toBe(
      "room for a 5.6 GB seat tree each for the 6-seat boots burst and the next (39.2 GB, within 8% of this 494.4 GB volume), rounded up",
    );
    expect(limits.reclaimWhy).toBe("15% of this 494.4 GB volume, rounded up");
  });

  it("keeps the seat-burst hold and scales the reclaim floor on a 1 TB volume", () => {
    const limits = calculatedDiskLimits({ totalKib: kibFor({ gb: 1000 }) });
    expect([limits.holdGb, limits.reclaimGb]).toStrictEqual([40, 150]);
  });

  it("caps the hold at 8% of a 256 GB volume and says the full burst is not reserved", () => {
    const limits = calculatedDiskLimits({ totalKib: kibFor({ gb: 256 }) });
    expect([limits.holdGb, limits.reclaimGb]).toStrictEqual([21, 39]);
    expect(limits.holdWhy).toBe(
      "8% of this 256 GB volume, rounded up — under the 39.2 GB a 6-seat boots burst and the next would take, so a full burst is not reserved",
    );
  });

  it("never holds under one whole seat tree on a tiny volume, and never reclaims under the hold", () => {
    const limits = calculatedDiskLimits({ totalKib: kibFor({ gb: 32 }) });
    expect([limits.holdGb, limits.reclaimGb]).toStrictEqual([6, 6]);
    expect(limits.reclaimWhy).toBe("the seat hold — 15% of this 32 GB volume is under it");
  });

  it("does its arithmetic on the one-decimal size its clause prints, so the clause never misstates it", () => {
    // 61,074,219 KiB is 62.540000256 GB unrounded: 8% of that rounds up to 6, of the printed 62.5 GB to 5.
    const limits = calculatedDiskLimits({ totalKib: 61_074_219 });
    expect([limits.volumeGb, limits.holdGb, limits.reclaimGb]).toStrictEqual([62.5, 6, 10]);
    expect(limits.holdWhy).toBe(
      "one 5.6 GB seat tree, rounded up — 8% of this 62.5 GB volume is less, so no burst is reserved",
    );
  });

  it("prints a total near the safe-integer limit to the right tenth", () => {
    // 9,007,199,252,783,203 KiB is 9,223,372,034.849999872 GB exactly; float `kib * 1024` read it as .85 and printed .9.
    expect(calculatedDiskLimits({ totalKib: 9_007_199_252_783_203 }).volumeGb).toBe(9_223_372_034.8);
  });

  it("states the seat burst the hold reserves", () => {
    expect(seatBurstGb()).toBe(39.2);
  });
});

describe("diskLimitsFor", () => {
  const setting = { holdGb: 31, reclaimGb: 63, version: 1 as const, volumeTotalKib: THIS_MACHINE_KIB };

  it("applies the owner's setting on the volume it was made on", () => {
    const resolved = diskLimitsFor({ setting, totalKib: THIS_MACHINE_KIB });
    expect(resolved.setting).toStrictEqual({ kind: "applied" });
    expect([resolved.limits.holdGb, resolved.limits.reclaimGb, resolved.limits.source]).toStrictEqual([
      31,
      63,
      "owner-set",
    ]);
  });

  it("keeps but does not apply a setting made on a volume of another size", () => {
    const resolved = diskLimitsFor({ setting, totalKib: kibFor({ gb: 1000 }) });
    expect(resolved.setting).toStrictEqual({ currentGb: 1000, kind: "different-volume", setOnGb: 494.4 });
    expect([resolved.limits.holdGb, resolved.limits.reclaimGb, resolved.limits.source]).toStrictEqual([
      40,
      150,
      "calculated",
    ]);
  });

  it("calculates both limits when there is no setting", () => {
    expect(diskLimitsFor({ setting: undefined, totalKib: THIS_MACHINE_KIB }).setting).toStrictEqual({
      kind: "absent",
    });
  });
});

describe("sameVolume", () => {
  it("is the same volume within 1% of the total the setting recorded and another beyond it", () => {
    expect(sameVolume({ setOnKib: THIS_MACHINE_KIB, totalKib: Math.round(THIS_MACHINE_KIB * 1.009) })).toBe(true);
    expect(sameVolume({ setOnKib: THIS_MACHINE_KIB, totalKib: Math.round(THIS_MACHINE_KIB * 1.02) })).toBe(false);
  });

  it("measures the 1% against the RECORDED total, so a 1.01% growth is another volume", () => {
    expect(sameVolume({ setOnKib: 100_000, totalKib: 101_010 })).toBe(false);
    expect(sameVolume({ setOnKib: 100_000, totalKib: 101_000 })).toBe(true);
  });
});

describe("resolveDiskLimits", () => {
  it("resolves none when the volume could not be read", () => {
    const resolution = resolveDiskLimits({ setting: { kind: "absent" }, volume: undefined });
    expect(resolution.kind).toBe("unavailable");
    expect(resolution).toMatchObject({ reason: "volume-unreadable" });
  });

  it("resolves none, never calculated limits, when the setting will not read", () => {
    const resolution = resolveDiskLimits({
      setting: { kind: "unreadable", message: "the disk limits setting at /x is malformed: version must be 1" },
      volume: volumeOf({ totalKib: THIS_MACHINE_KIB }),
    });
    expect(resolution).toStrictEqual({
      kind: "unavailable",
      message:
        "the disk limits setting at /x is malformed: version must be 1 — no disk limit is judged until it reads; slopweaver machine disk-limits clear removes it",
      reason: "setting-unreadable",
    });
  });

  it("resolves the calculated limits for a readable volume with no setting", () => {
    const resolution = resolveDiskLimits({
      setting: { kind: "absent" },
      volume: volumeOf({ totalKib: THIS_MACHINE_KIB }),
    });
    expect(resolution.kind).toBe("resolved");
    expect(resolution).toMatchObject({ value: { limits: { holdGb: 40, reclaimGb: 75 } } });
  });
});

describe("checkLimitPair", () => {
  it("accepts a reclaim floor equal to the hold", () => {
    expect(checkLimitPair({ holdGb: 40, reclaimGb: 40 }).isOk()).toBe(true);
  });

  it("refuses a reclaim floor under the hold", () => {
    expect(checkLimitPair({ holdGb: 40, reclaimGb: 39 })._unsafeUnwrapErr()).toStrictEqual([
      "reclaimGb 39 is under holdGb 40: the prune must start before seating holds",
    ]);
  });

  it("refuses a non-whole and a non-positive number, naming each", () => {
    expect(checkLimitPair({ holdGb: 0, reclaimGb: 7.5 })._unsafeUnwrapErr()).toStrictEqual([
      "holdGb must be a positive whole number of GB, got 0",
      "reclaimGb must be a positive whole number of GB, got 7.5",
    ]);
  });
});

describe("parseDiskLimitSetting", () => {
  it("parses a whole setting", () => {
    const value = { holdGb: 31, reclaimGb: 63, version: 1, volumeTotalKib: THIS_MACHINE_KIB };
    expect(unwrap(parseDiskLimitSetting({ value }))).toStrictEqual(value);
  });

  it("refuses a partial, unknown-keyed, wrong-version document by every problem", () => {
    expect(
      parseDiskLimitSetting({ value: { extra: true, holdGb: 31, version: 2, volumeTotalKib: -1 } })._unsafeUnwrapErr(),
    ).toStrictEqual([
      "unknown key(s): extra",
      "version must be 1, got 2",
      "volumeTotalKib must be a positive whole number, got -1",
      "reclaimGb must be a positive whole number of GB, got undefined",
    ]);
  });

  it("refuses a volume total too large to compare exactly", () => {
    const value = { holdGb: 31, reclaimGb: 63, version: 1, volumeTotalKib: 10_000_000_000_000_000 };
    expect(unwrapErr(parseDiskLimitSetting({ value }))).toStrictEqual([
      "volumeTotalKib must be a positive whole number, got 10000000000000000",
    ]);
  });

  it("refuses a document that is not an object", () => {
    expect(parseDiskLimitSetting({ value: [1] })._unsafeUnwrapErr()).toStrictEqual([
      "the disk limits setting is not a JSON object",
    ]);
  });
});
