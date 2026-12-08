/**
 * Disk limits for a test's disk reading, built through the real `resolveDiskLimits` so a fixture can never carry a
 * shape the code would not produce.
 */
import { type DiskLimitsResolution, resolveDiskLimits } from "../../../../live/machine/diskLimits.js";

/** The `df -k` total of the measured 500 GB machine's data volume. */
export const THIS_MACHINE_TOTAL_KIB = 482_797_652;

/**
 * The owner's setting applied on the measured volume.
 *
 * @param holdGb the seat hold
 * @param reclaimGb the reclaim floor
 * @returns a resolved, owner-set resolution
 */
export function ownerLimits({ holdGb, reclaimGb }: { holdGb: number; reclaimGb: number }): DiskLimitsResolution {
  return resolveDiskLimits({
    setting: {
      kind: "present",
      setting: { holdGb, reclaimGb, version: 1, volumeTotalKib: THIS_MACHINE_TOTAL_KIB },
    },
    volume: { availableKib: 0, totalKib: THIS_MACHINE_TOTAL_KIB, usedPct: 100 },
  });
}

/** A 40 GB hold and a 100 GB reclaim floor — the pair the disk tests were measured against. */
export const HOLD_40_RECLAIM_100 = ownerLimits({ holdGb: 40, reclaimGb: 100 });

/** No limits: the volume could not be read. */
export const NO_LIMITS: DiskLimitsResolution = resolveDiskLimits({ setting: { kind: "absent" }, volume: undefined });
