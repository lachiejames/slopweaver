import { describe, expect, it } from "vitest";

import type { VolumeReading } from "../../../../live/machine/diskFootprint.js";
import type { DiskLimitSettingRead, DiskLimitsResolution } from "../../../../live/machine/diskLimits.js";
import { readDiskInOrder } from "../../../../live/machine/read.js";
import type { PruneChanceReading } from "../../../../worktree/pruneChance.js";

const VOLUME: VolumeReading = { availableKib: 54_854_000, totalKib: 971_298_980, usedPct: 95 };

const NOT_WITNESSED: PruneChanceReading = { gap: "no-complete-pass", kind: "not-witnessed" };

const UNREADABLE: PruneChanceReading = { kind: "unreadable", message: "the prune log could not be read: EACCES" };

const OWNER_SETTING: DiskLimitSettingRead = {
  kind: "present",
  setting: { holdGb: 31, reclaimGb: 63, version: 1, volumeTotalKib: 971_298_980 },
};

describe("readDiskInOrder", () => {
  it("reads the prune log first, counts, reads df, then the setting, and only then hands the volume to the prune trigger", () => {
    const calls: string[] = [];
    const reading = readDiskInOrder({
      seams: {
        checkouts: ["/repo/a", "/repo/b"],
        countRepo: ({ repoRoot }) => {
          calls.push(`count ${repoRoot}`);
          return repoRoot === "/repo/a" ? 12 : null;
        },
        readPruneChance: () => {
          calls.push("prune log");
          return NOT_WITNESSED;
        },
        readSetting: () => {
          calls.push("setting");
          return OWNER_SETTING;
        },
        readVolume: () => {
          calls.push("df");
          return VOLUME;
        },
        requestPrune: ({ availableKib, chance }) => {
          calls.push(`prune? ${String(availableKib)} ${chance.kind}`);
        },
      },
    });
    expect(calls).toEqual([
      "prune log",
      "count /repo/a",
      "count /repo/b",
      "df",
      "setting",
      "prune? 54854000 not-witnessed",
    ]);
    expect(reading.pruneChance).toEqual(NOT_WITNESSED);
    expect(reading.volume).toEqual(VOLUME);
    expect(reading.repos).toEqual([
      { registered: 12, repoRoot: "/repo/a" },
      { registered: null, repoRoot: "/repo/b" },
    ]);
    expect(reading.registeredTotal).toBe(12);
  });

  it("hands the trigger the very witness and limits it returns, so the trigger and the report judge alike", () => {
    const handed: { chance: PruneChanceReading; limits: DiskLimitsResolution }[] = [];
    const reading = readDiskInOrder({
      seams: {
        checkouts: [],
        countRepo: () => 0,
        readPruneChance: () => UNREADABLE,
        readSetting: () => OWNER_SETTING,
        readVolume: () => VOLUME,
        requestPrune: ({ chance, limits }) => {
          handed.push({ chance, limits });
        },
      },
    });
    expect(handed[0]!.chance).toBe(reading.pruneChance);
    expect(handed[0]!.limits).toBe(reading.limits);
    expect(reading.limits).toMatchObject({ kind: "resolved", value: { limits: { holdGb: 31, reclaimGb: 63 } } });
  });

  it("asks the trigger with no reading and no limits when df could not be read, and still counts", () => {
    const calls: string[] = [];
    const reading = readDiskInOrder({
      seams: {
        checkouts: ["/repo/a"],
        countRepo: () => 3,
        readPruneChance: () => NOT_WITNESSED,
        readSetting: () => ({ kind: "absent" }),
        readVolume: () => undefined,
        requestPrune: ({ availableKib, chance, limits }) => {
          calls.push(`prune? ${String(availableKib)} ${chance.kind} ${limits.kind}`);
        },
      },
    });
    expect(calls).toEqual(["prune? undefined not-witnessed unavailable"]);
    expect(reading.volume).toBe(undefined);
    expect(reading.registeredTotal).toBe(3);
  });
});
