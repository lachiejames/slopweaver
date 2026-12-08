/**
 * Which HOLD thresholds one capacity reading crossed — the compressor, the swapfile count, the 1-minute load, a
 * stalled hook, the boots in flight and the disk floor — each as a clause naming its subject and both numbers,
 * and the two thresholds derived from the machine rather than fixed: the load hold and the disk floor.
 * `./capacity.ts` owns the other thresholds' measured history and assembles the report around these clauses;
 * `./recentBoots.ts`'s `machineHoldStands` and `holdBlocksWait` say which consumers a `boots` or `disk` clause
 * reaches.
 */
import type { CompressorGauge, LoadAverage } from "./capacityParse.js";
import type { GradeReason } from "./capacityVerdict.js";
import { cpuLoadHolding, IDLE_HOLD_FLOOR_PCT } from "./cpuLoadHold.js";
import { type DiskReading, volumeFreeGb } from "./diskFootprint.js";
import { limitsOf } from "./diskLimits.js";
import { briefDuration, type FleetLoadReading, stalledHookLabel, stalledSessions } from "./fleetLoad.js";
import { type RecentBootsReading, recentBootsClause, recentBootsHolding } from "./recentBoots.js";

export { cpuLoadHolding, DEFAULT_LOAD_HOLD, IDLE_HOLD_FLOOR_PCT, loadHoldFor } from "./cpuLoadHold.js";

/**
 * The load's hold clause, or `undefined` when {@link cpuLoadHolding} clears it: both load numbers, then the idle
 * beside its floor, or that idle went unmeasured so load judged alone.
 */
function loadHoldReason({
  load,
  loadHold,
  idlePct,
}: {
  load: LoadAverage | undefined;
  loadHold: number;
  idlePct: number | undefined;
}): GradeReason | undefined {
  if (load === undefined || !cpuLoadHolding({ idlePct, load1: load.load1, loadHold })) {
    return undefined;
  }
  let idle = "idle unmeasured, so load judged alone";
  if (idlePct !== undefined) {
    idle = `${String(idlePct)}% idle, under the ${String(IDLE_HOLD_FLOOR_PCT)}% floor`;
  }
  return { subject: "cpu", text: `1-min load ${String(load.load1)}, hold at ${String(loadHold)}, ${idle}` };
}

/*
 * The disk floor: the seat hold of the reading's disk limits (`./diskLimits.ts`), calculated from the volume or the
 * owner's setting for it. A disk 85% full with Finder showing 150 GB is no reason to hold; the question the hold
 * answers is "would the next seats bring the disk dangerously close to full?", and the `worktree-prune` triggers
 * should keep it from ever being asked. So the hold reserves only growth that has not happened yet. A live session's
 * tree is ALREADY inside `df`'s used figure, so reserving it again counts it twice: that floor grew with the fleet
 * and held 53 sessions at 308 GB with 262.5 GB free.
 *
 * What can still grow fast is the seats about to start. The `boots` hold (`./recentBoots.ts`) stops seating once
 * its burst have started inside its window, so the calculated hold reserves a tree each for that burst and the next
 * seat, capped at a share of the volume. RESIDUE, stated: a live tree that has not installed yet (~0.28 GB) can
 * still grow to the full figure later, and nothing here models that — noticing disk falling from any cause is the
 * `disk-unrelieved` investigation's, not this floor's. Finder's free figure is `df`'s available PLUS the APFS
 * purgeable space, so `df` available is a LOWER bound on what the owner sees. Reproduce the reading:
 * `df -k "$SLOPWEAVER_HOME"`.
 */

export { NEXT_SEAT_TREES, SEAT_TREE_GB } from "./diskLimits.js";

/** The `df`-available GB the volume holds below, and the derivation the hold clause says beside it. */
export interface DiskFloor {
  readonly gb: number;
  readonly why: string;
}

/**
 * The disk floor a reading holds below: its disk limits' seat hold and the clause that says how it was reached, or
 * `undefined` when the reading resolved no disk limits. It takes no session count on purpose: a live session's tree
 * is already in `df`'s used figure.
 *
 * @param disk the disk reading, or `undefined` when it was not taken
 * @returns the floor and its derivation
 */
export function diskFloorFor({ disk }: { disk: DiskReading | undefined }): DiskFloor | undefined {
  const limits = limitsOf({ resolution: disk?.limits });
  if (limits === undefined) {
    return undefined;
  }
  return { gb: limits.holdGb, why: limits.holdWhy };
}

/**
 * The disk floor's hold clause, or `undefined` when the volume is at or above it, was not read, or resolved no disk
 * limits. Judged on {@link volumeFreeGb}'s one-decimal figure, the number every surface prints beside the floor, so
 * no page can say "28.0 GB free, under the 28 GB" while the raw KiB sit a hair below it.
 *
 * @param disk the disk reading, or `undefined` when it was not taken
 * @returns the clause naming both numbers, the floor's derivation and the remedy
 */
function diskHold({ disk }: { disk: DiskReading | undefined }): GradeReason | undefined {
  const diskFloor = diskFloorFor({ disk });
  const freeGb = volumeFreeGb({ volume: disk?.volume });
  if (diskFloor === undefined || freeGb === undefined || freeGb >= diskFloor.gb) {
    return undefined;
  }
  return {
    subject: "disk",
    text:
      `disk ${String(freeGb)} GB free (df, Finder shows at least this), hold below ` +
      `${String(diskFloor.gb)} GB — ${diskFloor.why}; run slopweaver worktree prune --apply`,
  };
}

/** The compressor and swapfile hold clauses, in that order — the two readings the kernel panic's log graded. */
function memoryHoldReasons({
  compressor,
  swapfileCount,
  segmentsHoldPct,
  swapfileHoldCount,
}: {
  compressor: CompressorGauge | undefined;
  swapfileCount: number | undefined;
  segmentsHoldPct: number;
  swapfileHoldCount: number;
}): GradeReason[] {
  const reasons: GradeReason[] = [];
  if (compressor !== undefined && compressor.segmentsPct >= segmentsHoldPct) {
    reasons.push({
      subject: "memory",
      text: `compressor at ${String(compressor.segmentsPct)}% of its segments limit, hold at ${String(segmentsHoldPct)}%`,
    });
  }
  if (swapfileCount !== undefined && swapfileCount >= swapfileHoldCount) {
    reasons.push({
      subject: "memory",
      text: `${String(swapfileCount)} swapfiles, hold at ${String(swapfileHoldCount)}`,
    });
  }
  return reasons;
}

/**
 * The compressor, swapfile, load, stalled-hook, boots and disk HOLD thresholds, and which of them this reading
 * crossed, in that order.
 *
 * @param segmentsHoldPct the compressor-segments percentage that holds
 * @param swapfileHoldCount the swapfile count that holds
 * @param loadHold the 1-minute load that holds, already sized to the core count
 * @param idlePct `top`'s idle percentage, which clears a load hold at or above {@link IDLE_HOLD_FLOOR_PCT}
 * @param hookStallHoldSeconds how long one hook may stall before its session holds the machine
 * @param disk the disk reading the seat hold is judged on, or `undefined` for a gauge that reads no disk
 * @returns one clause per crossing, empty when nothing held
 */
export function holdReasons({
  compressor,
  swapfileCount,
  load,
  segmentsHoldPct,
  swapfileHoldCount,
  loadHold,
  idlePct,
  fleet,
  hookStallHoldSeconds,
  boots,
  disk,
}: {
  compressor: CompressorGauge | undefined;
  swapfileCount: number | undefined;
  load: LoadAverage | undefined;
  segmentsHoldPct: number;
  swapfileHoldCount: number;
  loadHold: number;
  idlePct: number | undefined;
  fleet: FleetLoadReading;
  hookStallHoldSeconds: number;
  boots: RecentBootsReading;
  disk: DiskReading | undefined;
}): readonly GradeReason[] {
  const reasons = [...memoryHoldReasons({ compressor, segmentsHoldPct, swapfileCount, swapfileHoldCount })];
  const loadReason = loadHoldReason({ idlePct, load, loadHold });
  if (loadReason !== undefined) {
    reasons.push(loadReason);
  }
  // One clause per stalled session, never only the worst: two sessions wedged on hooks at once are two
  // different tool calls to stop, and the stalled-session incident had one of them running nineteen in parallel.
  for (const session of stalledSessions({ reading: fleet, stallHoldSeconds: hookStallHoldSeconds })) {
    reasons.push({
      subject: "cpu",
      // `stalledSessions` selects on a defined `hookStallSeconds`, so the reading is always there.
      text: `session ${session.sessionId} has its ${stalledHookLabel({ script: session.hookStallScript })} stalled ${briefDuration({ seconds: session.hookStallSeconds! })}, hold at ${briefDuration({ seconds: hookStallHoldSeconds })}`,
    });
  }
  if (recentBootsHolding({ reading: boots })) {
    reasons.push({ subject: "boots", text: recentBootsClause({ reading: boots }) });
  }
  const floor = diskHold({ disk });
  if (floor !== undefined) {
    reasons.push(floor);
  }
  return reasons;
}
