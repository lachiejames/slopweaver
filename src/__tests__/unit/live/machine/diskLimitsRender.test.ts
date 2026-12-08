/** `src/live/machine/diskLimitsRender.ts`: the summary `machine capacity` prints and the detail `machine disk-limits` prints. */
import { describe, expect, it } from "vitest";

import { resolveDiskLimits } from "../../../../live/machine/diskLimits.js";
import { diskLimitsDetailLines, diskLimitsSummaryLines } from "../../../../live/machine/diskLimitsRender.js";

import { NO_LIMITS, ownerLimits, THIS_MACHINE_TOTAL_KIB } from "./diskLimitsFixture.js";

const VOLUME = { availableKib: 1, totalKib: THIS_MACHINE_TOTAL_KIB, usedPct: 91 };

const CALCULATED = resolveDiskLimits({ setting: { kind: "absent" }, volume: VOLUME });

/** A setting made on a 1000 GB volume, read on this one. */
const CARRIED = resolveDiskLimits({
  setting: { kind: "present", setting: { holdGb: 31, reclaimGb: 63, version: 1, volumeTotalKib: 976_562_500 } },
  volume: VOLUME,
});

describe("diskLimitsSummaryLines", () => {
  it("names both calculated limits and the volume they came from", () => {
    expect(diskLimitsSummaryLines({ resolution: CALCULATED })).toStrictEqual([
      "disk limits: hold 40 GB, reclaim 75 GB — calculated from this 494.4 GB volume",
    ]);
  });

  it("names the owner's setting as the source when it applies", () => {
    expect(diskLimitsSummaryLines({ resolution: ownerLimits({ holdGb: 31, reclaimGb: 63 }) })).toStrictEqual([
      "disk limits: hold 31 GB, reclaim 63 GB — the owner's setting",
    ]);
  });

  it("adds a line for a setting made on another volume, which is not applied", () => {
    expect(diskLimitsSummaryLines({ resolution: CARRIED })).toStrictEqual([
      "disk limits: hold 40 GB, reclaim 75 GB — calculated from this 494.4 GB volume",
      "disk limits: the owner's setting was made on a 1000 GB volume and is NOT applied on this 494.4 GB one — slopweaver machine disk-limits set re-makes it here, clear removes it",
    ]);
  });

  it("says why no limit is judged", () => {
    expect(diskLimitsSummaryLines({ resolution: NO_LIMITS })).toStrictEqual([
      "disk limits: none judged — the state home's volume could not be read with df, so no disk limit is judged",
    ]);
  });
});

describe("diskLimitsDetailLines", () => {
  it("prints each limit with its arithmetic, then the source", () => {
    expect(diskLimitsDetailLines({ resolution: CALCULATED })).toStrictEqual([
      "hold 40 GB — room for a 5.6 GB seat tree each for the 6-seat boots burst and the next (39.2 GB, within 8% of this 494.4 GB volume), rounded up",
      "reclaim 75 GB — 15% of this 494.4 GB volume, rounded up",
      "source: calculated from this 494.4 GB volume",
    ]);
  });

  it("ends on the setting's standing when it was not applied", () => {
    expect(diskLimitsDetailLines({ resolution: CARRIED }).at(-1)).toBe(
      "the owner's setting was made on a 1000 GB volume and is NOT applied on this 494.4 GB one — slopweaver machine disk-limits set re-makes it here, clear removes it",
    );
  });
});
