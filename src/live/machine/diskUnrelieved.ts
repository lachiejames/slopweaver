/**
 * Whether one capacity reading shows the disk UNRELIEVED — under the reclaim floor now, after the prune has had its
 * chance (`../../worktree/pruneChance.ts`). One module, so the anomaly that seats an investigation (`./anomaly.ts`)
 * and the capacity document the tick gate reads (`./capacityRender.ts`, `./capacityBrief.ts`) can never disagree.
 *
 * It is the second layer of disk management and deliberately NOT a hold: `holdSubjects` never carries it, the seat
 * HOLD is its own lower limit (`./diskLimits.ts`, `./capacityHolds.ts`), and nothing waits on it. It seats a visible
 * investigation. Both floors are the reading's own, so a reading with no disk limits is never unrelieved.
 */
import type { PruneChanceReading, PruneChanceWitness } from "../../worktree/pruneChance.js";
import { diskUnrelieved } from "../../worktree/pruneChance.js";
import { worktreePruneFloorGb } from "../../worktree/pruneFloor.js";
import type { DiskReading } from "./diskFootprint.js";
import { limitsOf } from "./diskLimits.js";

/**
 * The reclaim floor a disk reading is judged under, or `undefined` when it resolved no disk limits.
 *
 * @param disk the reading's disk half, or `undefined` when none was taken
 * @returns `../../worktree/pruneFloor.ts#worktreePruneFloorGb` over the reading's limits
 */
export function reclaimFloorOf({ disk }: { disk: DiskReading | undefined }): number | undefined {
  const limits = limitsOf({ resolution: disk?.limits });
  if (limits === undefined) {
    return undefined;
  }
  return worktreePruneFloorGb({ limits });
}

/**
 * The witness that the disk is unrelieved on this reading, or `undefined` when it is not.
 *
 * @param disk the reading's disk half, or `undefined` when none was taken
 * @returns the triple that proves it, or `undefined` — always for a reading with no disk limits
 */
export function diskUnrelievedWitness({ disk }: { disk: DiskReading | undefined }): PruneChanceWitness | undefined {
  const chance = disk?.pruneChance;
  const floorGb = reclaimFloorOf({ disk });
  if (chance?.kind !== "had-chance" || floorGb === undefined) {
    return undefined;
  }
  if (!diskUnrelieved({ availableKib: disk?.volume?.availableKib, chance, floorGb })) {
    return undefined;
  }
  return chance.witness;
}

/** The three fields both capacity documents carry for the disk half of the gate. */
export interface DiskUnrelievedFields {
  /** The reclaim floor the prune launches under, in GB, or `undefined` when the reading resolved no disk limits. */
  readonly diskReclaimFloorGb: number | undefined;
  /** Whether {@link diskUnrelievedWitness} found a witness. */
  readonly diskUnrelieved: boolean;
  /** What the prune log said, or `undefined` when no disk reading was taken. */
  readonly pruneChance: PruneChanceReading | undefined;
}

/**
 * The disk-unrelieved fields of a capacity document.
 *
 * @param disk the reading's disk half, or `undefined` when none was taken
 * @returns the three fields
 */
export function diskUnrelievedFields({ disk }: { disk: DiskReading | undefined }): DiskUnrelievedFields {
  return {
    diskReclaimFloorGb: reclaimFloorOf({ disk }),
    diskUnrelieved: diskUnrelievedWitness({ disk }) !== undefined,
    pruneChance: disk?.pruneChance,
  };
}
