/**
 * The disk limits as the lines `machine capacity` and `machine disk-limits` print: both numbers, where each came
 * from, and what became of the owner's setting. Pure.
 */
import type { DiskLimitsResolution, ResolvedDiskLimits } from "./diskLimits.js";

/** The setting's standing, as a clause, or `undefined` when there is nothing to say about it. */
function settingClause({ resolved }: { resolved: ResolvedDiskLimits }): string | undefined {
  const { setting } = resolved;
  if (setting.kind !== "different-volume") {
    return undefined;
  }
  return (
    `the owner's setting was made on a ${String(setting.setOnGb)} GB volume and is NOT applied on this ` +
    `${String(setting.currentGb)} GB one — slopweaver machine disk-limits set re-makes it here, clear removes it`
  );
}

/**
 * The one-line summary `machine capacity` prints under the disk line.
 *
 * @param resolution the reading's disk limits
 * @returns the line, the unavailable reason, and the setting's standing when it was not applied
 */
export function diskLimitsSummaryLines({ resolution }: { resolution: DiskLimitsResolution }): readonly string[] {
  if (resolution.kind === "unavailable") {
    return [`disk limits: none judged — ${resolution.message}`];
  }
  const { limits } = resolution.value;
  const source =
    limits.source === "owner-set" ? "the owner's setting" : `calculated from this ${String(limits.volumeGb)} GB volume`;
  const line = `disk limits: hold ${String(limits.holdGb)} GB, reclaim ${String(limits.reclaimGb)} GB — ${source}`;
  const standing = settingClause({ resolved: resolution.value });
  return standing === undefined ? [line] : [line, `disk limits: ${standing}`];
}

/**
 * The full lines `machine disk-limits` prints: each limit with the arithmetic behind it.
 *
 * @param resolution the disk limits read now
 * @returns the lines, one per limit, then the source and the setting's standing
 */
export function diskLimitsDetailLines({ resolution }: { resolution: DiskLimitsResolution }): readonly string[] {
  if (resolution.kind === "unavailable") {
    return [`disk limits: none judged — ${resolution.message}`];
  }
  const { limits } = resolution.value;
  const lines = [
    `hold ${String(limits.holdGb)} GB — ${limits.holdWhy}`,
    `reclaim ${String(limits.reclaimGb)} GB — ${limits.reclaimWhy}`,
    limits.source === "owner-set"
      ? `source: the owner's setting, on this ${String(limits.volumeGb)} GB volume`
      : `source: calculated from this ${String(limits.volumeGb)} GB volume`,
  ];
  const standing = settingClause({ resolved: resolution.value });
  return standing === undefined ? lines : [...lines, standing];
}
