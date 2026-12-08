import { describe, expect, it } from "vitest";

import type { VolumeReading } from "../../../../live/machine/diskFootprint.js";
import { readDiskInOrder } from "../../../../live/machine/read.js";
import type { PruneChanceReading } from "../../../../worktree/pruneChance.js";

const VOLUME: VolumeReading = { availableKib: 54_854_000, totalKib: 971_298_980, usedPct: 95 };

const NOT_WITNESSED: PruneChanceReading = { gap: "no-complete-pass", kind: "not-witnessed" };

const UNREADABLE: PruneChanceReading = { kind: "unreadable", message: "the prune log could not be read: EACCES" };

describe("readDiskInOrder", () => {
  it("reads the prune log first, counts, reads df, and only then hands the volume to the prune trigger", () => {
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
        readVolume: () => {
          calls.push("df");
          return VOLUME;
        },
        requestPrune: ({ availableKib, chance }) => {
          calls.push(`prune? ${String(availableKib)} ${chance.kind}`);
        },
      },
    });
    expect(calls).toEqual(["prune log", "count /repo/a", "count /repo/b", "df", "prune? 54854000 not-witnessed"]);
    expect(reading.pruneChance).toEqual(NOT_WITNESSED);
    expect(reading.volume).toEqual(VOLUME);
    expect(reading.repos).toEqual([
      { registered: 12, repoRoot: "/repo/a" },
      { registered: null, repoRoot: "/repo/b" },
    ]);
    expect(reading.registeredTotal).toBe(12);
  });

  it("hands the trigger the very witness it read first, so the trigger can stand down on it", () => {
    const handed: PruneChanceReading[] = [];
    const reading = readDiskInOrder({
      seams: {
        checkouts: [],
        countRepo: () => 0,
        readPruneChance: () => UNREADABLE,
        readVolume: () => VOLUME,
        requestPrune: ({ chance }) => {
          handed.push(chance);
        },
      },
    });
    expect(handed).toEqual([UNREADABLE]);
    expect(handed[0]).toBe(reading.pruneChance);
  });

  it("asks the trigger with no reading when df could not be read, and still counts", () => {
    const calls: string[] = [];
    const reading = readDiskInOrder({
      seams: {
        checkouts: ["/repo/a"],
        countRepo: () => 3,
        readPruneChance: () => NOT_WITNESSED,
        readVolume: () => undefined,
        requestPrune: ({ availableKib, chance }) => {
          calls.push(`prune? ${String(availableKib)} ${chance.kind}`);
        },
      },
    });
    expect(calls).toEqual(["prune? undefined not-witnessed"]);
    expect(reading.volume).toBe(undefined);
    expect(reading.registeredTotal).toBe(3);
  });
});
