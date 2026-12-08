/*
 * `machineAnomaly` on an UNRELIEVED disk — under the reclaim floor after the prune had its chance. The second layer
 * of disk management: it seats an investigation from any cause, signs one constant string so the backoff doubles,
 * carries no kill, and is never a hold.
 */
import { describe, expect, it } from "vitest";

import {
  DISK_UNRELIEVED_LABEL,
  DISK_UNRELIEVED_SIGNATURE,
  machineAnomaly,
} from "../../../../../live/machine/anomaly.js";
import type { DiskReading } from "../../../../../live/machine/diskFootprint.js";
import type { DiskLimitsResolution } from "../../../../../live/machine/diskLimits.js";
import { type PruneChanceReading, pruneChanceFromLines } from "../../../../../worktree/pruneChance.js";
import { HOLD_40_RECLAIM_100, NO_LIMITS, ownerLimits } from "../diskLimitsFixture.js";
import { hog, report, unwrapSubject } from "./harness.js";

/** 69.6 GB free, as `df -k` counts it — the reading the five-hour episode sat at. */
const SIXTY_NINE_GB_KIB = 67_968_750;
/** Exactly 100 GB. */
const AT_FLOOR_KIB = 97_656_250;
/** 266 GB free, the reading the owner said must never hold or alarm. */
const TWO_SIXTY_SIX_GB_KIB = 259_765_625;

const WITNESSED = pruneChanceFromLines({
  lines: [
    "2026-12-07T02:11:14.109Z cause=threshold free=64.4GB launching: worktree prune --apply --if-idle",
    'prune-progress {"candidates":68,"owedAfter":56,"removed":12,"scanComplete":true}',
    "2026-12-07T02:33:57.428Z cause=threshold free=65.4GB launching: worktree prune --apply --if-idle",
  ],
});

/** A disk reading with `availableKib` free, the stated prune-log reading, and a 100 GB reclaim floor unless given. */
const disk = ({
  availableKib,
  pruneChance,
  limits = HOLD_40_RECLAIM_100,
}: {
  availableKib: number;
  pruneChance: PruneChanceReading;
  limits?: DiskLimitsResolution;
}): DiskReading => ({
  limits,
  pruneChance,
  registeredTotal: 56,
  repos: [],
  volume: { availableKib, totalKib: 482_000_000, usedPct: 86 },
});

describe("machineAnomaly on an unrelieved disk", () => {
  it("dispatches under the floor after a whole pass, naming the disk from any cause and no kill", () => {
    const verdict = machineAnomaly({
      report: report({ disk: disk({ availableKib: SIXTY_NINE_GB_KIB, pruneChance: WITNESSED }) }),
    });

    expect(verdict).toStrictEqual({
      kind: "anomalous",
      signature: DISK_UNRELIEVED_SIGNATURE,
      subject: {
        kill: undefined,
        label: DISK_UNRELIEVED_LABEL,
        sessionId: undefined,
        tree: [],
        why:
          "69.6 GB free, under the 100 GB reclaim floor: a threshold prune launched at 2026-12-07T02:11:14.109Z " +
          "(64.4 GB), a whole pass then removed 12 of 68 candidates with 56 still owed, and the next launch at " +
          "2026-12-07T02:33:57.428Z (65.4 GB, 23 min later) was still under it. Investigate what is eating the disk " +
          "from ANY cause, not only worktrees; run `slopweaver worktree prune` (no --apply) to read what it owes and " +
          "why; clean only what is proven safe; and when the owner must act or decide something destructive, send " +
          "the pinned supervisor one line — only it files the floating note",
      },
      triggers: ["disk-unrelieved"],
    });
  });

  it("stays clear exactly at the floor, at 266 GB, and under the floor with no witness", () => {
    const unwitnessed: PruneChanceReading = { gap: "no-complete-pass", kind: "not-witnessed" };
    const readings = [
      disk({ availableKib: AT_FLOOR_KIB, pruneChance: WITNESSED }),
      disk({ availableKib: TWO_SIXTY_SIX_GB_KIB, pruneChance: WITNESSED }),
      disk({ availableKib: SIXTY_NINE_GB_KIB, pruneChance: unwitnessed }),
    ];

    expect(readings.map((reading) => machineAnomaly({ report: report({ disk: reading }) }))).toStrictEqual([
      { kind: "clear" },
      { kind: "clear" },
      { kind: "clear" },
    ]);
  });

  it("judges the reading's own reclaim floor, and stays clear on a reading with no disk limits", () => {
    const at63 = disk({
      availableKib: SIXTY_NINE_GB_KIB,
      limits: ownerLimits({ holdGb: 31, reclaimGb: 63 }),
      pruneChance: WITNESSED,
    });
    const noLimits = disk({ availableKib: SIXTY_NINE_GB_KIB, limits: NO_LIMITS, pruneChance: WITNESSED });

    expect([at63, noLimits].map((reading) => machineAnomaly({ report: report({ disk: reading }) }))).toStrictEqual([
      { kind: "clear" },
      { kind: "clear" },
    ]);
  });

  it("never touches the hold: the report's hold and subjects are what they were", () => {
    const reading = report({ disk: disk({ availableKib: SIXTY_NINE_GB_KIB, pruneChance: WITNESSED }) });

    expect(machineAnomaly({ report: reading })).toMatchObject({
      triggers: ["disk-unrelieved"],
    });
    expect(reading.hold).toBe(false);
    expect(reading.holdSubjects).toStrictEqual([]);
  });

  it("signs the same string whatever the free figure, the witness or a co-trigger, listing every line that fired", () => {
    const later = pruneChanceFromLines({
      lines: [
        "2026-12-07T06:43:07.256Z cause=threshold free=70.7GB launching: worktree prune --apply --if-idle",
        'prune-progress {"candidates":31,"owedAfter":30,"removed":1,"scanComplete":true}',
        "2026-12-07T07:10:26.631Z cause=threshold free=69.6GB launching: worktree prune --apply --if-idle",
      ],
    });
    const verdicts = [
      machineAnomaly({
        report: report({ disk: disk({ availableKib: SIXTY_NINE_GB_KIB, pruneChance: WITNESSED }) }),
      }),
      machineAnomaly({
        report: report({
          cpuHogs: { cpuAttributed: true, hogs: [hog()] },
          disk: disk({ availableKib: 60_000_000, pruneChance: later }),
          hold: true,
          holdSubjects: ["cpu"],
        }),
      }),
    ];

    expect(verdicts).toMatchObject([
      { signature: DISK_UNRELIEVED_SIGNATURE, triggers: ["disk-unrelieved"] },
      { signature: DISK_UNRELIEVED_SIGNATURE, triggers: ["hold", "single-process", "disk-unrelieved"] },
    ]);
    expect(unwrapSubject({ verdict: verdicts[1]! }).kill).toBe(undefined);
  });
});
