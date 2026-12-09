/**
 * The disk limits — the seat HOLD and the RECLAIM floor, in `df`-available GB — calculated from the volume the
 * state home sits on, every reading, or the owner's setting for that volume.
 *
 * ## The owner's ruling, and the failure it answers
 *
 * On the worktree and disk card the owner ruled that the fleet uses "limits calculated from each
 * machine, adjustable later without asking during setup". Both limits had been constants tuned on a 1 TB machine:
 * a 40 GB hold and a 100 GB reclaim floor. MEASURED on the 500 GB machine the fleet moved to, `df -k
 * "$SLOPWEAVER_HOME"` read 482,797,652 KiB total (494.4 GB) with 42.5 GB available, so the 100 GB floor sat
 * permanently out of reach: every prune pass ended under it, the disk read UNRELIEVED for good, and the threshold
 * trigger relaunched pass after pass over the same kept trees (`../../worktree/pruneChance.ts`).
 *
 * ## The formula
 *
 * - **Hold**: the smaller of {@link DISK_HOLD_SHARE} of the volume and the seat burst — a {@link SEAT_TREE_GB}
 *   tree each for the boots burst and the next seat — rounded up, and never under one seat tree. 40 GB on this
 *   494.4 GB volume and on any larger one; 21 GB on a 256 GB one.
 * - **Reclaim**: {@link DISK_RECLAIM_SHARE} of the volume, rounded up, and never under the hold. 75 GB here, 150 GB
 *   on a 1 TB volume. The share is Slopweaver's operating policy, not an Apple threshold (Apple publishes none);
 *   what it buys is the gap before the hold — here 35 GB, room for six measured seat trees — in which the prune
 *   runs before seating stops.
 *
 * **The residue, stated:** under about 490 GB the hold no longer reserves the whole seven-tree burst, only its
 * share of the volume, and the hold clause says so whenever that is the case.
 *
 * ## The owner's setting
 *
 * Setup asks nothing: with no setting, both limits are calculated. `slopweaver machine disk-limits set` records
 * the owner's two numbers WITH the size of the volume they were set on, and a setting read on a volume of another
 * size — a state home carried to a new Mac — is kept and reported but not applied, so a limit chosen for one disk
 * never silently governs another.
 *
 * Pure: numbers in, limits out. The stored setting is `./diskLimitsStore.ts`; the `df` read is `./read.ts`.
 */
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

import type { VolumeReading } from "./diskFootprint.js";
import { DEFAULT_RECENT_BOOTS_HOLD } from "./recentBoots.js";

/**
 * The disk one seat's worktree costs at its largest measured, in GB. MEASURED, `du -sk <worktree>`: three
 * acme-admin seat trees at 4,521,988 / 5,327,640 / 5,471,152 KiB, a built slopweaver tree at 3,136,508 KiB and an
 * unbuilt one at 282,028 KiB.
 */
export const SEAT_TREE_GB = 5.6;

/** The seat the hold is asked about, beside the boots burst. */
export const NEXT_SEAT_TREES = 1;

/** The share of the volume the hold is capped at, so a small disk is not held most of the time. */
export const DISK_HOLD_SHARE = 0.08;

/** The share of the volume under which the prune reclaims. */
const DISK_RECLAIM_SHARE = 0.15;

/**
 * How far a volume's `df` total may differ from the one a setting recorded and still be the same volume. APFS
 * reports the container's size, which does not move with use; the slack only absorbs a resize, never a new disk.
 */
const SAME_VOLUME_TOLERANCE = 0.01;

/** The owner's setting, as the `machine-disk-limits` register holds it. */
export interface DiskLimitSetting {
  readonly version: 1;
  /** The `df -k` total of the volume the setting was made on. */
  readonly volumeTotalKib: number;
  readonly holdGb: number;
  readonly reclaimGb: number;
}

/** Both limits in force, and why each is the number it is. */
export interface DiskLimits {
  /** The volume's size, in GB to one decimal. */
  readonly volumeGb: number;
  /** Free GB under which discretionary seating holds. */
  readonly holdGb: number;
  /** Free GB under which the worktree prune reclaims. Never under {@link DiskLimits.holdGb}. */
  readonly reclaimGb: number;
  readonly source: "calculated" | "owner-set";
  readonly holdWhy: string;
  readonly reclaimWhy: string;
}

/**
 * What became of the owner's setting on this reading.
 *
 * @internal
 */
export type DiskLimitSettingStanding =
  | { readonly kind: "absent" }
  | { readonly kind: "applied" }
  | { readonly kind: "different-volume"; readonly setOnGb: number; readonly currentGb: number };

/** The limits in force on one reading, and what became of the owner's setting. */
export interface ResolvedDiskLimits {
  readonly limits: DiskLimits;
  readonly setting: DiskLimitSettingStanding;
}

/** What a read of the owner's setting found. */
export type DiskLimitSettingRead =
  | { readonly kind: "absent" }
  | { readonly kind: "present"; readonly setting: DiskLimitSetting }
  | { readonly kind: "unreadable"; readonly message: string };

/**
 * The limits one disk reading carries — or why there are none, in which case nothing is judged against a
 * limit: no hold, no threshold prune, no unrelieved verdict. Never a fixed number standing in.
 */
export type DiskLimitsResolution =
  | { readonly kind: "resolved"; readonly value: ResolvedDiskLimits }
  | {
      readonly kind: "unavailable";
      readonly reason: "volume-unreadable" | "setting-unreadable";
      readonly message: string;
    };

/**
 * KiB to GB (10^9 bytes, Finder's unit) at one decimal, in whole-number arithmetic: `kib * 1024` as a JS number
 * rounds once a total nears `Number.MAX_SAFE_INTEGER`, which printed a 9.2 PB volume's tenth wrong.
 */
function kibToOneDecimalGb({ kib }: { kib: number }): number {
  const tenths = (BigInt(kib) * 1024n + 50_000_000n) / 100_000_000n;
  return Number(tenths) / 10;
}

/** One decimal, the precision every surface prints a size at. */
function oneDecimal({ gb }: { gb: number }): number {
  return Math.round(gb * 10) / 10;
}

/**
 * The seat burst in GB: a {@link SEAT_TREE_GB} tree each for the boots burst and the next seat.
 *
 * @returns 39.2 at today's six-seat boots hold
 */
export function seatBurstGb(): number {
  return oneDecimal({ gb: (DEFAULT_RECENT_BOOTS_HOLD + NEXT_SEAT_TREES) * SEAT_TREE_GB });
}

/** The hold calculated from a volume of `volumeGb`, and the clause that says how. */
function calculatedHold({ volumeGb }: { volumeGb: number }): { gb: number; why: string } {
  const burst = seatBurstGb();
  const share = volumeGb * DISK_HOLD_SHARE;
  const sharePct = `${String(Math.round(DISK_HOLD_SHARE * 100))}% of this ${String(oneDecimal({ gb: volumeGb }))} GB volume`;
  const floor = Math.ceil(SEAT_TREE_GB);
  const fromShareOrBurst = Math.ceil(Math.min(share, burst));
  if (fromShareOrBurst < floor) {
    return {
      gb: floor,
      why: `one ${String(SEAT_TREE_GB)} GB seat tree, rounded up — ${sharePct} is less, so no burst is reserved`,
    };
  }
  if (burst <= share) {
    return {
      gb: fromShareOrBurst,
      why: `room for a ${String(SEAT_TREE_GB)} GB seat tree each for the ${String(DEFAULT_RECENT_BOOTS_HOLD)}-seat boots burst and the next (${String(burst)} GB, within ${sharePct}), rounded up`,
    };
  }
  return {
    gb: fromShareOrBurst,
    why: `${sharePct}, rounded up — under the ${String(burst)} GB a ${String(DEFAULT_RECENT_BOOTS_HOLD)}-seat boots burst and the next would take, so a full burst is not reserved`,
  };
}

/** The reclaim floor calculated from a volume of `volumeGb`, never under `holdGb`. */
function calculatedReclaim({ volumeGb, holdGb }: { volumeGb: number; holdGb: number }): { gb: number; why: string } {
  const sharePct = `${String(Math.round(DISK_RECLAIM_SHARE * 100))}% of this ${String(oneDecimal({ gb: volumeGb }))} GB volume`;
  const share = Math.ceil(volumeGb * DISK_RECLAIM_SHARE);
  if (share < holdGb) {
    return { gb: holdGb, why: `the seat hold — ${sharePct} is under it` };
  }
  return { gb: share, why: `${sharePct}, rounded up` };
}

/**
 * Both limits calculated from a volume's size alone.
 *
 * @param totalKib the volume's `df -k` total
 * @returns the calculated limits
 */
export function calculatedDiskLimits({ totalKib }: { totalKib: number }): DiskLimits {
  // The one-decimal size every clause prints is the size the arithmetic uses, so a clause never misstates it.
  const volumeGb = kibToOneDecimalGb({ kib: totalKib });
  const hold = calculatedHold({ volumeGb });
  const reclaim = calculatedReclaim({ holdGb: hold.gb, volumeGb });
  return {
    holdGb: hold.gb,
    holdWhy: hold.why,
    reclaimGb: reclaim.gb,
    reclaimWhy: reclaim.why,
    source: "calculated",
    volumeGb,
  };
}

/**
 * Whether a setting recorded on a volume of `setOnKib` describes the volume now reading `totalKib`.
 *
 * @param setOnKib the total the setting recorded
 * @param totalKib the total read now
 * @returns true within {@link SAME_VOLUME_TOLERANCE} of the total the setting recorded
 */
export function sameVolume({ setOnKib, totalKib }: { setOnKib: number; totalKib: number }): boolean {
  return Math.abs(setOnKib - totalKib) <= setOnKib * SAME_VOLUME_TOLERANCE;
}

/**
 * The limits for a volume, given what the owner's setting read as: the owner's setting when it was made on this
 * volume, else both limits calculated.
 *
 * @param totalKib the volume's `df -k` total
 * @param setting the owner's setting, or `undefined` when there is none
 * @returns the limits in force and what became of the setting
 */
export function diskLimitsFor({
  totalKib,
  setting,
}: {
  totalKib: number;
  setting: DiskLimitSetting | undefined;
}): ResolvedDiskLimits {
  const calculated = calculatedDiskLimits({ totalKib });
  if (setting === undefined) {
    return { limits: calculated, setting: { kind: "absent" } };
  }
  if (!sameVolume({ setOnKib: setting.volumeTotalKib, totalKib })) {
    return {
      limits: calculated,
      setting: {
        currentGb: calculated.volumeGb,
        kind: "different-volume",
        setOnGb: kibToOneDecimalGb({ kib: setting.volumeTotalKib }),
      },
    };
  }
  return {
    limits: {
      holdGb: setting.holdGb,
      holdWhy: "the owner's setting (slopweaver machine disk-limits)",
      reclaimGb: setting.reclaimGb,
      reclaimWhy: "the owner's setting (slopweaver machine disk-limits)",
      source: "owner-set",
      volumeGb: calculated.volumeGb,
    },
    setting: { kind: "applied" },
  };
}

/**
 * The limits one disk reading carries.
 *
 * @param volume the `df` reading, or `undefined` when it could not be read
 * @param setting what the owner's setting read as
 * @returns the resolved limits, or why there are none
 */
export function resolveDiskLimits({
  volume,
  setting,
}: {
  volume: VolumeReading | undefined;
  setting: DiskLimitSettingRead;
}): DiskLimitsResolution {
  if (volume === undefined) {
    return {
      kind: "unavailable",
      message: "the state home's volume could not be read with df, so no disk limit is judged",
      reason: "volume-unreadable",
    };
  }
  if (setting.kind === "unreadable") {
    return {
      kind: "unavailable",
      message: `${setting.message} — no disk limit is judged until it reads; slopweaver machine disk-limits clear removes it`,
      reason: "setting-unreadable",
    };
  }
  const owner = setting.kind === "present" ? setting.setting : undefined;
  return { kind: "resolved", value: diskLimitsFor({ setting: owner, totalKib: volume.totalKib }) };
}

/**
 * The limits a reading resolved, or `undefined` when it resolved none.
 *
 * @param resolution the reading's resolution, or `undefined` when no disk reading was taken
 * @returns the limits in force
 */
export function limitsOf({ resolution }: { resolution: DiskLimitsResolution | undefined }): DiskLimits | undefined {
  if (resolution?.kind !== "resolved") {
    return undefined;
  }
  return resolution.value.limits;
}

/** Whether a value is a positive whole number exact in a JS number, so a size comparison never rounds. */
function wholePositive({ value }: { value: unknown }): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * Check a hold and reclaim pair the owner gives.
 *
 * @param holdGb the seat hold
 * @param reclaimGb the reclaim floor
 * @returns ok, or every problem with the pair
 */
export function checkLimitPair({ holdGb, reclaimGb }: { holdGb: unknown; reclaimGb: unknown }): Result<void> {
  const problems: string[] = [];
  if (!wholePositive({ value: holdGb })) {
    problems.push(`holdGb must be a positive whole number of GB, got ${String(holdGb)}`);
  }
  if (!wholePositive({ value: reclaimGb })) {
    problems.push(`reclaimGb must be a positive whole number of GB, got ${String(reclaimGb)}`);
  }
  if (problems.length === 0 && Number(reclaimGb) < Number(holdGb)) {
    problems.push(
      `reclaimGb ${String(reclaimGb)} is under holdGb ${String(holdGb)}: the prune must start before seating holds`,
    );
  }
  if (problems.length > 0) {
    return err(problems);
  }
  return ok(undefined);
}

/** The keys a setting document holds, and nothing else. */
const SETTING_KEYS = ["holdGb", "reclaimGb", "version", "volumeTotalKib"] as const;

/**
 * Parse a setting document. Every malformed shape is refused by name, never read as no setting.
 *
 * @param value the parsed JSON
 * @returns the setting, or every problem with it
 */
export function parseDiskLimitSetting({ value }: { value: unknown }): Result<DiskLimitSetting> {
  if (!isRecord(value)) {
    return err(["the disk limits setting is not a JSON object"]);
  }
  const problems: string[] = [];
  const unknown = Object.keys(value).filter((key) => !(SETTING_KEYS as readonly string[]).includes(key));
  if (unknown.length > 0) {
    problems.push(`unknown key(s): ${unknown.join(", ")}`);
  }
  if (value["version"] !== 1) {
    problems.push(`version must be 1, got ${String(value["version"])}`);
  }
  if (!wholePositive({ value: value["volumeTotalKib"] })) {
    problems.push(`volumeTotalKib must be a positive whole number, got ${String(value["volumeTotalKib"])}`);
  }
  const pair = checkLimitPair({ holdGb: value["holdGb"], reclaimGb: value["reclaimGb"] });
  if (pair.isErr()) {
    problems.push(...pair.error);
  }
  if (problems.length > 0) {
    return err(problems);
  }
  return ok({
    holdGb: Number(value["holdGb"]),
    reclaimGb: Number(value["reclaimGb"]),
    version: 1,
    volumeTotalKib: Number(value["volumeTotalKib"]),
  });
}
