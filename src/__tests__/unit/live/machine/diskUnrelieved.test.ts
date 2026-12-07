/** `src/live/machine/diskUnrelieved.ts`: the three fields both capacity documents carry for the disk half of the gate. */
import { describe, expect, it } from "vitest";

import type { DiskReading } from "../../../../live/machine/diskFootprint.js";
import { diskUnrelievedFields } from "../../../../live/machine/diskUnrelieved.js";
import { type PruneChanceReading, pruneChanceFromLines } from "../../../../worktree/pruneChance.js";

const WITNESSED = pruneChanceFromLines({
  lines: [
    "2026-12-07T02:11:14.109Z cause=threshold free=64.4GB launching: worktree prune --apply --if-idle",
    'prune-progress {"candidates":68,"owedAfter":56,"removed":12,"scanComplete":true}',
    "2026-12-07T02:33:57.428Z cause=threshold free=65.4GB launching: worktree prune --apply --if-idle",
  ],
});

/** A disk reading with `availableKib` free and the stated prune-log reading. */
const disk = ({
  availableKib,
  pruneChance,
}: {
  availableKib: number;
  pruneChance: PruneChanceReading;
}): DiskReading => ({
  pruneChance,
  registeredTotal: 56,
  repos: [],
  volume: { availableKib, totalKib: 482_000_000, usedPct: 86 },
});

describe("diskUnrelievedFields", () => {
  it("reads unrelieved under the floor with a witness, carrying the floor and the log's reading", () => {
    expect(
      diskUnrelievedFields({ disk: disk({ availableKib: 67_968_750, pruneChance: WITNESSED }), floorGb: 100 }),
    ).toStrictEqual({ diskReclaimFloorGb: 100, diskUnrelieved: true, pruneChance: WITNESSED });
  });

  it("reads relieved over the floor, and carries an unreadable log rather than hiding it", () => {
    const unreadable: PruneChanceReading = { kind: "unreadable", message: "the prune log could not be read: EACCES" };

    expect(
      diskUnrelievedFields({ disk: disk({ availableKib: 259_765_625, pruneChance: WITNESSED }), floorGb: 100 })
        .diskUnrelieved,
    ).toBe(false);
    expect(
      diskUnrelievedFields({ disk: disk({ availableKib: 1, pruneChance: unreadable }), floorGb: 100 }),
    ).toStrictEqual({ diskReclaimFloorGb: 100, diskUnrelieved: false, pruneChance: unreadable });
  });

  it("reads no disk reading as not unrelieved, with no prune-log reading", () => {
    expect(diskUnrelievedFields({ disk: undefined, floorGb: 100 })).toStrictEqual({
      diskReclaimFloorGb: 100,
      diskUnrelieved: false,
      pruneChance: undefined,
    });
  });
});
