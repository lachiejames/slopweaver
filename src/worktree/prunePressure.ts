/**
 * What a `worktree prune --apply` spends its window on, and whether free disk is under the prune floor
 * (`./pruneFloor.ts`: the reclaim floor or the seat hold, whichever is higher, both calculated from the volume or the
 * owner's setting for it).
 *
 * **The window goes to unique bytes, and a `node_modules` holds almost none.** MEASURED on this
 * repository, counting single-link files with `find <dir> -type f -ls` (field 4 is the link count):
 *
 * - a queued tree outside `node_modules`: 33,222 files, 0.284 GB, every file single-link;
 * - the reclaim-trash batch the running apply was emptying (one tree's `node_modules`): 157,727 files, 4 of them
 *   single-link, 0.0004 GB unique — the rest are hardlinks into yarn's store;
 * - a gone worktree's plugin mirror root: 14,508 files, 0.126 GB, every file single-link.
 *
 * Again: a trash batch `du` reads at 2.0 GB held 332 KB in single-link files
 * (`find <batch> -type f -links 1 -print0 | xargs -0 du -ck | tail -1`).
 *
 * The governed delete runs at about 1,000 entries per 3.5 s (the apply's `rm` children sampled every 0.5 s), so
 * the one trash batch a routine run used to empty after each removal cost about nine minutes of a fifteen-minute
 * window and freed nothing; that is why five threshold runs removed 7, 4, 0, 2 and 4 trees. So EVERY apply now
 * removes trees, then frees gone mirrors, then spends only what is left on the trash. Dropping a kept tree's
 * `node_modules` is the same hardlinks, so only a routine run, off pressure, does it.
 */
import type { VolumeReading } from "../live/machine/diskFootprint.js";
import { type DiskLimitSettingRead, limitsOf, resolveDiskLimits } from "../live/machine/diskLimits.js";
import { worktreePruneFloorGb } from "./pruneFloor.js";
import { thresholdPruneOwed } from "./pruneTrigger.js";

/** Which inode-only phase an apply runs, decided afresh when the phase would start. */
export interface PressureReclaimPolicy {
  /** Drop kept trees' `node_modules` after the removals. */
  readonly runDepsPass: boolean;
}

/**
 * The phases an apply runs given whether free disk is under the prune floor right now.
 *
 * @param diskPressure whether free disk is under the prune floor at this decision
 * @param mergedOnly whether the caller narrowed the run to the absorbed classes, which never drops dependencies
 * @returns the phases to run
 */
export function pressureReclaimPolicy({
  diskPressure,
  mergedOnly,
}: {
  diskPressure: boolean;
  mergedOnly: boolean;
}): PressureReclaimPolicy {
  return { runDepsPass: !diskPressure && !mergedOnly };
}

/**
 * One pressure reading: whether free disk is under the floor, and why no floor was judged when none was.
 *
 * @internal
 */
export interface DiskPressureReading {
  readonly pressure: boolean;
  /** Why the reading resolved no disk limits, or `undefined` when it resolved them. */
  readonly noLimitsWhy: string | undefined;
}

/**
 * Whether free disk is under the prune floor, from one `df` read and the owner's setting: the floor is that same
 * reading's disk limits (`../live/machine/diskLimits.ts`), so no second `df` is taken for the volume's size. An
 * unreadable volume, or a setting that will not read, is not pressure: the routine brakes are the safe side, and the
 * reading carries why so the caller can say so.
 *
 * @param volume the volume's `df -k` reading, or `undefined` when it could not be read
 * @param setting what the owner's disk limits setting file held
 * @returns the pressure, and why no limits were judged when none were
 */
export function diskPressureFrom({
  volume,
  setting,
}: {
  volume: VolumeReading | undefined;
  setting: DiskLimitSettingRead;
}): DiskPressureReading {
  const resolution = resolveDiskLimits({ setting, volume });
  if (resolution.kind === "unavailable") {
    return { noLimitsWhy: resolution.message, pressure: false };
  }
  // A resolved reading always came from a read volume, and always carries limits.
  const limits = limitsOf({ resolution })!;
  return {
    noLimitsWhy: undefined,
    pressure: thresholdPruneOwed({ availableKib: volume!.availableKib, floorGb: worktreePruneFloorGb({ limits }) }),
  };
}

/**
 * A pressure check that says ONCE per distinct reason why it judged no floor, so an apply that re-reads pressure
 * before every tree never runs silently on routine pacing, and never repeats the same line per tree.
 *
 * @param read one fresh pressure reading
 * @param warn where the reason is written
 * @returns the pressure check the apply's pacer calls
 */
export function pressureCheckSayingWhy({
  read,
  warn,
}: {
  read: () => DiskPressureReading;
  warn: (line: string) => void;
}): () => boolean {
  const said = new Set<string>();
  return () => {
    const reading = read();
    if (reading.noLimitsWhy !== undefined && !said.has(reading.noLimitsWhy)) {
      said.add(reading.noLimitsWhy);
      warn(`worktree prune: routine pacing, no disk pressure judged — ${reading.noLimitsWhy}`);
    }
    return reading.pressure;
  };
}
