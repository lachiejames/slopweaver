/**
 * Whether one capacity reading shows the disk UNRELIEVED — under the reclaim floor now, after the prune has had its
 * chance (`../../worktree/pruneChance.ts`). One module, so the anomaly that seats an investigation (`./anomaly.ts`)
 * and the capacity document the tick gate reads (`./capacityRender.ts`, `./capacityBrief.ts`) can never disagree.
 *
 * It is the second layer of disk management and deliberately NOT a hold: `holdSubjects` never carries it, the seat
 * HOLD stays the owner's 40 GB (`./capacityHolds.ts`), and nothing waits on it. It seats a visible investigation.
 */
import type { PruneChanceReading, PruneChanceWitness } from "../../worktree/pruneChance.js";
import { diskUnrelieved } from "../../worktree/pruneChance.js";
import { worktreePruneFloorGb } from "../../worktree/pruneFloor.js";
import type { DiskReading } from "./diskFootprint.js";

/**
 * The witness that the disk is unrelieved on this reading, or `undefined` when it is not.
 *
 * @param disk the reading's disk half, or `undefined` when none was taken
 * @param floorGb the reclaim floor — `../../worktree/pruneFloor.ts#worktreePruneFloorGb`
 * @returns the triple that proves it, or `undefined`
 */
export function diskUnrelievedWitness({
  disk,
  floorGb,
}: {
  disk: DiskReading | undefined;
  floorGb: number;
}): PruneChanceWitness | undefined {
  const chance = disk?.pruneChance;
  if (chance?.kind !== "had-chance") {
    return undefined;
  }
  if (!diskUnrelieved({ availableKib: disk?.volume?.availableKib, chance, floorGb })) {
    return undefined;
  }
  return chance.witness;
}

/** The three fields both capacity documents carry for the disk half of the gate. */
export interface DiskUnrelievedFields {
  /** The reclaim floor the prune launches under, in GB. */
  readonly diskReclaimFloorGb: number;
  /** Whether {@link diskUnrelievedWitness} found a witness. */
  readonly diskUnrelieved: boolean;
  /** What the prune log said, or `undefined` when no disk reading was taken. */
  readonly pruneChance: PruneChanceReading | undefined;
}

/**
 * The disk-unrelieved fields of a capacity document.
 *
 * @param disk the reading's disk half, or `undefined` when none was taken
 * @param floorGb the reclaim floor, defaulting to the one the prune launches under
 * @returns the three fields
 */
export function diskUnrelievedFields({
  disk,
  floorGb = worktreePruneFloorGb(),
}: {
  disk: DiskReading | undefined;
  floorGb?: number;
}): DiskUnrelievedFields {
  return {
    diskReclaimFloorGb: floorGb,
    diskUnrelieved: diskUnrelievedWitness({ disk, floorGb }) !== undefined,
    pruneChance: disk?.pruneChance,
  };
}
