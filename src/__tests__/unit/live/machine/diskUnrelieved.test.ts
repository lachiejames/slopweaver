/** `src/live/machine/diskUnrelieved.ts`: the three fields both capacity documents carry for the disk half of the gate. */
import { describe, expect, it } from "vitest";

import type { DiskReading } from "../../../../live/machine/diskFootprint.js";
import type { DiskLimitsResolution } from "../../../../live/machine/diskLimits.js";
import { diskUnrelievedFields } from "../../../../live/machine/diskUnrelieved.js";
import { type PruneChanceReading, pruneChanceFromLines } from "../../../../worktree/pruneChance.js";

import { NO_LIMITS, ownerLimits } from "./diskLimitsFixture.js";

const WITNESSED = pruneChanceFromLines({
  lines: [
    "2026-12-07T02:11:14.109Z cause=threshold free=64.4GB launching: worktree prune --apply --if-idle",
    'prune-progress {"candidates":68,"owedAfter":56,"removed":12,"scanComplete":true}',
    "2026-12-07T02:33:57.428Z cause=threshold free=65.4GB launching: worktree prune --apply --if-idle",
  ],
});

/** An owner-set 31 GB hold and 63 GB reclaim floor, so a surviving fixed floor would redden every case. */
const LIMITS_31_63 = ownerLimits({ holdGb: 31, reclaimGb: 63 });

/** A disk reading with `availableKib` free, the stated prune-log reading and limits. */
const disk = ({
  availableKib,
  pruneChance,
  limits = LIMITS_31_63,
}: {
  availableKib: number;
  pruneChance: PruneChanceReading;
  limits?: DiskLimitsResolution;
}): DiskReading => ({
  limits,
  pruneChance,
  registeredTotal: 56,
  repos: [],
  volume: { availableKib, totalKib: 482_797_652, usedPct: 86 },
});

/** 59.6 GB free: under the 63 GB reclaim floor, over the 31 GB hold. */
const UNDER_FLOOR_KIB = 58_203_125;

describe("diskUnrelievedFields", () => {
  it("reads unrelieved under the reading's own floor with a witness, carrying that floor and the log's reading", () => {
    expect(
      diskUnrelievedFields({ disk: disk({ availableKib: UNDER_FLOOR_KIB, pruneChance: WITNESSED }) }),
    ).toStrictEqual({ diskReclaimFloorGb: 63, diskUnrelieved: true, pruneChance: WITNESSED });
  });

  it("reads relieved over the floor, and carries an unreadable log rather than hiding it", () => {
    const unreadable: PruneChanceReading = { kind: "unreadable", message: "the prune log could not be read: EACCES" };

    expect(
      diskUnrelievedFields({ disk: disk({ availableKib: 67_968_750, pruneChance: WITNESSED }) }).diskUnrelieved,
    ).toBe(false);
    expect(diskUnrelievedFields({ disk: disk({ availableKib: 1, pruneChance: unreadable }) })).toStrictEqual({
      diskReclaimFloorGb: 63,
      diskUnrelieved: false,
      pruneChance: unreadable,
    });
  });

  it("reads a reading with no disk limits as not unrelieved and carries no floor", () => {
    expect(
      diskUnrelievedFields({ disk: disk({ availableKib: 1, limits: NO_LIMITS, pruneChance: WITNESSED }) }),
    ).toStrictEqual({ diskReclaimFloorGb: undefined, diskUnrelieved: false, pruneChance: WITNESSED });
  });

  it("reads no disk reading as not unrelieved, with no floor and no prune-log reading", () => {
    expect(diskUnrelievedFields({ disk: undefined })).toStrictEqual({
      diskReclaimFloorGb: undefined,
      diskUnrelieved: false,
      pruneChance: undefined,
    });
  });
});
