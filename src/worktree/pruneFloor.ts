/**
 * The one free-disk floor the worktree prune reclaims to: the reading's reclaim floor, or its seat hold, whichever
 * is higher — both calculated from the volume or the owner's setting for it (`../live/machine/diskLimits.ts`).
 *
 * The two answer different questions — the reclaim floor is "start reclaiming early", the hold is "is the next seat
 * safe" — and the hold sits under it by construction. The `max` stays as an invariant guard: a prune that read
 * itself relieved below the hold would leave the fleet held with nothing reclaiming. MEASURED, the failure the guard
 * exists for, when the hold still scaled with live sessions: 16 put it at 100.8 GB while the prune judged pressure
 * against a fixed 100 GB; the apply crossed 100 GB, stopped at the routine cap with 260 removals owed, and the fleet
 * sat held on disk (`$SLOPWEAVER_HOME/worktree-bundles/auto-prune.log` beside `slopweaver machine capacity`).
 */
import type { DiskLimits } from "../live/machine/diskLimits.js";

/**
 * The free-disk floor, in GB, under which the prune is under pressure and the threshold trigger launches one —
 * unless the disk reads unrelieved over the seat hold (`./pruneTriggerLaunch.ts#thresholdStandsDown`).
 *
 * @param limits the disk limits in force on this reading
 * @returns the higher of the reclaim floor and the seat hold
 */
export function worktreePruneFloorGb({ limits }: { limits: DiskLimits }): number {
  return Math.max(limits.reclaimGb, limits.holdGb);
}
