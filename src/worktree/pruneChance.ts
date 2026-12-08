/**
 * WHETHER THE PRUNE HAS HAD ITS CHANCE — the witness the second layer of disk management stands on.
 *
 * ## The two layers, and the gap between them
 *
 * The owner's steer: worktree management is two layers. The first is deterministic and runs by itself — the
 * threshold trigger launches `worktree prune --apply --if-idle` on a disk reading under the reclaim floor
 * (`./pruneTrigger.ts`, `./pruneFloor.ts`), and the hourly row runs it besides. This witness also stands that
 * threshold launch down while free space is over the seat hold (`./pruneTriggerLaunch.ts#thresholdStandsDown`):
 * once the prune has had its whole chance, another pass re-scans the same kept trees. The second is judgement: when the
 * disk stays low anyway, something is wrong with the pruning, or something ELSE is eating the disk that the prune
 * cannot see, and a visible session goes and looks. The first layer existed; nothing turned its failure into the
 * second.
 *
 * MEASURED, the failure: `auto-prune.log` held thirteen threshold launches across five hours, every one at 60–72 GB
 * free under the then-fixed 100 GB floor, while the passes between them removed 12, 7, 8, 12 and then 0, 1, 2, 0, 0,
 * 0, 1 trees with 30 still owed — every one a pre-cut tree whose salvage correctly refuses to publish another
 * history (`./salvageTrunkHistory.ts`). Five hours under the floor, and nothing escalated.
 * Re-read the series with
 * `grep -E '^20[0-9-]+T.*cause=threshold|^prune-progress ' "$SLOPWEAVER_HOME/worktree-bundles/auto-prune.log" | tail -30`.
 *
 * ## The witness, exactly, and why it is a relation rather than a duration
 *
 * Read the log's two stable interfaces in line order: a threshold launch's heading (`./pruneTriggerLaunch.ts`)
 * and an apply's `prune-progress` line (`./pruneProgress.ts`). The prune HAS HAD ITS CHANCE when the log holds
 *
 *   T1 < P < T2
 *
 * where T2 is the newest threshold launch, P the newest COMPLETE pass (`scanComplete: true`) before it, and T1 the
 * newest threshold launch before P. A threshold launch is only ever written under the floor, so the triple says:
 * the disk was under the floor, a whole prune pass then ran to its end, and the disk was still under the floor
 * afterwards. No minimum duration is invented; the span T2 − T1 is reported, never judged.
 *
 * `P`'s removal counts are evidence, never terms: a pass that removed twelve trees and left the disk under the
 * floor has still not relieved it.
 *
 * **The claim boundary, stated rather than discovered.** The log records no reading ABOVE the floor and no run id,
 * so two things are not proved: that the disk never crossed back above the floor between T1 and T2, and that P
 * belongs to the launch at T1 rather than to an hourly pass. So a disk that recovered for a day and dipped again
 * can witness on its first new launch, off yesterday's T1 and an hourly P. That costs one investigation that finds
 * a prune already running, and the dispatch backoff keeps it to one; it is the residue of an investigation
 * trigger, never of a hold.
 *
 * Missing evidence is `not-witnessed`, naming which part is missing — never a zero and never "relieved". A line
 * that CLAIMS to be one of the two interfaces and does not parse is an error, because skipping it could hide the
 * very pass or launch the witness turns on.
 *
 * Pure: lines in, a reading out. The tail read is `./pruneChanceRead.ts`.
 */
import { z } from "zod";

import { err, ok, type Result } from "#lib/result.js";
import { PRUNE_PROGRESS_PREFIX, type PruneProgress } from "./pruneProgress.js";
import { type PruneTriggerCause, pruneTriggerCommand } from "./pruneTrigger.js";

/**
 * One threshold launch as its heading recorded it.
 *
 * @internal reached through {@link PruneChanceWitness}; no consumer names the type itself.
 */
export interface ThresholdPruneLaunch {
  /** The heading's own instant, ISO 8601. */
  readonly observedIso: string;
  /** The free disk the launch was made at, in GB, as the heading printed it (one decimal). */
  readonly freeGb: number;
}

/** The triple that proves the prune had its chance, and how long it spans. */
export interface PruneChanceWitness {
  /** The newest threshold launch before the complete pass. */
  readonly before: ThresholdPruneLaunch;
  /** The newest complete pass before the newest launch. */
  readonly pass: PruneProgress;
  /** The newest threshold launch of all. */
  readonly after: ThresholdPruneLaunch;
  /** Whole seconds from `before` to `after` — reported, never judged. */
  readonly spanSeconds: number;
}

/**
 * Which part of the witness the log does not hold.
 *
 * @internal reached through {@link PruneChanceReading}; no consumer names the type itself.
 */
export type PruneChanceGap = "no-threshold-launch" | "no-complete-pass" | "no-earlier-threshold-launch";

/** What the log says about whether the prune has had its chance. */
export type PruneChanceReading =
  | { readonly kind: "had-chance"; readonly witness: PruneChanceWitness }
  | { readonly kind: "not-witnessed"; readonly gap: PruneChanceGap }
  /** The log could not be read, or a line claiming to be an interface would not parse. Never a clear. */
  | { readonly kind: "unreadable"; readonly message: string };

/** One event the witness reads. Every other line in the log is prose and is skipped. */
export type PruneLogEvent =
  | { readonly kind: "threshold-launch"; readonly launch: ThresholdPruneLaunch }
  | { readonly kind: "progress"; readonly progress: PruneProgress };

/** A heading line names a launch of SOME cause. */
interface MalformedHeadingError {
  readonly code: "MALFORMED_HEADING";
  readonly message: string;
}

/** A `prune-progress` line whose document is not the four fields `./pruneProgress.ts` writes. */
interface MalformedProgressError {
  readonly code: "MALFORMED_PROGRESS";
  readonly message: string;
}

/** Why one log line that claims to be an interface would not parse. */
export type PruneChanceParseError = MalformedHeadingError | MalformedProgressError;

/** The factories for {@link PruneChanceParseError}. */
const PruneChanceParseErrors = {
  malformedHeading: ({ line }: { line: string }): MalformedHeadingError => ({
    code: "MALFORMED_HEADING",
    message: `a prune launch heading did not parse: ${line.slice(0, 160)}`,
  }),
  malformedProgress: ({ line }: { line: string }): MalformedProgressError => ({
    code: "MALFORMED_PROGRESS",
    message: `a ${PRUNE_PROGRESS_PREFIX} line did not parse: ${line.slice(0, 160)}`,
  }),
} as const;

/**
 * Anything opening with a date-shaped instant, any whitespace and `cause` claims to be a launch heading — wide on
 * purpose, so a heading torn by a tab or a lost fraction fails loudly instead of passing as prose.
 */
const HEADING_CLAIM = /^\d{4}-\d{2}-\d{2}T\S*\s+cause\b/u;

/**
 * A heading exactly as `./pruneTriggerLaunch.ts` writes it, anchored at both ends: `toISOString`'s instant, the
 * cause, a free figure, and the argv. The argv is checked against `./pruneTrigger.ts#pruneTriggerCommand` for that
 * cause, so a line naming any other command is malformed rather than a launch. MEASURED: every heading in both
 * live log files matched this shape exactly (`grep -c ' cause='` against the anchored pattern, 741 and 328).
 */
const HEADING =
  /^(?<iso>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) cause=(?<cause>threshold|schedule)(?: free=(?<free>\d+(?:\.\d+)?)GB)? launching: (?<argv>[ -~]+)$/u;

/** The document a `prune-progress` line carries, exactly the four fields its writer orders. */
const progressSchema = z
  .object({
    candidates: z.number().int().nonnegative(),
    owedAfter: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
    scanComplete: z.boolean(),
  })
  .strict();

/** Parse a heading that claimed to be one, or say it did not parse. */
function parseHeading({ line }: { line: string }): Result<PruneLogEvent | undefined, PruneChanceParseError> {
  const groups = HEADING.exec(line)?.groups;
  if (groups === undefined) {
    return err(PruneChanceParseErrors.malformedHeading({ line }));
  }
  const iso = groups["iso"];
  const cause: PruneTriggerCause = groups["cause"] === "schedule" ? "schedule" : "threshold";
  const free = groups["free"];
  const argvMatches = groups["argv"] === pruneTriggerCommand({ cause }).join(" ");
  // A threshold launch always carries its free figure and a schedule launch never does.
  const freeShapeMatches = (cause === "threshold") === (free !== undefined);
  if (iso === undefined || !Number.isFinite(Date.parse(iso)) || !argvMatches || !freeShapeMatches) {
    return err(PruneChanceParseErrors.malformedHeading({ line }));
  }
  if (free === undefined) {
    return ok(undefined);
  }
  return ok({ kind: "threshold-launch", launch: { freeGb: Number(free), observedIso: iso } });
}

/** Parse a `prune-progress` line, or say it did not parse. */
function parseProgress({ line }: { line: string }): Result<PruneLogEvent, PruneChanceParseError> {
  if (!line.startsWith(`${PRUNE_PROGRESS_PREFIX} {`)) {
    return err(PruneChanceParseErrors.malformedProgress({ line }));
  }
  let document: unknown;
  try {
    document = JSON.parse(line.slice(PRUNE_PROGRESS_PREFIX.length + 1));
  } catch {
    return err(PruneChanceParseErrors.malformedProgress({ line }));
  }
  const parsed = progressSchema.safeParse(document);
  if (!parsed.success) {
    return err(PruneChanceParseErrors.malformedProgress({ line }));
  }
  return ok({ kind: "progress", progress: parsed.data });
}

/**
 * Read one log line as an event the witness turns on.
 *
 * @param line one line of `auto-prune.log`, without its newline
 * @returns the event, `undefined` for prose and for a schedule launch, or the error naming a line that claimed
 *   to be an interface and did not parse
 */
export function parsePruneLogLine({
  line,
}: {
  line: string;
}): Result<PruneLogEvent | undefined, PruneChanceParseError> {
  // Any line opening with the prefix claims the interface, whatever follows it: one torn by a tab or a missing
  // space is malformed, never prose, because skipping it could hide the very pass the witness turns on.
  // Judged on the line with its leading whitespace dropped, so an indented interface line is a claim too; the
  // parsers below then read the RAW line, which an indent makes malformed.
  const claim = line.trimStart();
  if (claim.startsWith(PRUNE_PROGRESS_PREFIX)) {
    return parseProgress({ line });
  }
  if (HEADING_CLAIM.test(claim)) {
    return parseHeading({ line });
  }
  return ok(undefined);
}

/** The index of the last event at or before `before` satisfying `match`, or -1. */
function lastIndexBefore({
  events,
  before,
  match,
}: {
  events: readonly PruneLogEvent[];
  before: number;
  match: (event: PruneLogEvent) => boolean;
}): number {
  for (let index = before; index >= 0; index -= 1) {
    const event = events[index];
    if (event !== undefined && match(event)) {
      return index;
    }
  }
  return -1;
}

/**
 * Fold the log's events, in line order, into whether the prune has had its chance — the newest T1 < P < T2.
 *
 * @param events the parsed events, oldest first
 * @returns `had-chance` with the triple, or `not-witnessed` naming the part the log does not hold
 */
function pruneChanceFromEvents({ events }: { events: readonly PruneLogEvent[] }): PruneChanceReading {
  const isLaunch = (event: PruneLogEvent): boolean => event.kind === "threshold-launch";
  const isComplete = (event: PruneLogEvent): boolean => event.kind === "progress" && event.progress.scanComplete;
  const afterIndex = lastIndexBefore({ before: events.length - 1, events, match: isLaunch });
  if (afterIndex < 0) {
    return { gap: "no-threshold-launch", kind: "not-witnessed" };
  }
  const passIndex = lastIndexBefore({ before: afterIndex - 1, events, match: isComplete });
  if (passIndex < 0) {
    return { gap: "no-complete-pass", kind: "not-witnessed" };
  }
  const beforeIndex = lastIndexBefore({ before: passIndex - 1, events, match: isLaunch });
  if (beforeIndex < 0) {
    return { gap: "no-earlier-threshold-launch", kind: "not-witnessed" };
  }
  const after = events[afterIndex];
  const pass = events[passIndex];
  const before = events[beforeIndex];
  if (after?.kind !== "threshold-launch" || pass?.kind !== "progress" || before?.kind !== "threshold-launch") {
    // Unreachable: each index was found by the predicate that names its kind.
    return { gap: "no-threshold-launch", kind: "not-witnessed" };
  }
  const spanMs = Date.parse(after.launch.observedIso) - Date.parse(before.launch.observedIso);
  return {
    kind: "had-chance",
    witness: {
      after: after.launch,
      before: before.launch,
      pass: pass.progress,
      spanSeconds: Math.round(spanMs / 1000),
    },
  };
}

/**
 * Read a run of log lines, oldest first, into the reading. The first line that claims an interface and does not
 * parse makes the whole reading `unreadable`, naming it.
 *
 * @param lines the log's lines in order, a partial first line already dropped by the reader
 * @returns the reading
 */
export function pruneChanceFromLines({ lines }: { lines: readonly string[] }): PruneChanceReading {
  const events: PruneLogEvent[] = [];
  for (const line of lines) {
    const parsed = parsePruneLogLine({ line });
    if (parsed.isErr()) {
      return { kind: "unreadable", message: parsed.error.message };
    }
    if (parsed.value !== undefined) {
      events.push(parsed.value);
    }
  }
  return pruneChanceFromEvents({ events });
}

/**
 * Whether the disk is UNRELIEVED: under the reclaim floor now, on the raw KiB, and the prune has had its chance.
 *
 * Strict on the floor, as `./pruneTrigger.ts#thresholdPruneOwed` is: exactly the floor is not under it. An unread
 * volume or an unwitnessed or unreadable log is never unrelieved — the reading says which, and the report carries
 * it.
 *
 * @param availableKib `df -k`'s available column now, or `undefined` when unread
 * @param floorGb the reclaim floor in GB — `./pruneFloor.ts#worktreePruneFloorGb`
 * @param chance what the prune log says
 * @returns true only for a read volume under the floor with a witnessed chance
 */
export function diskUnrelieved({
  availableKib,
  floorGb,
  chance,
}: {
  availableKib: number | undefined;
  floorGb: number;
  chance: PruneChanceReading;
}): boolean {
  if (availableKib === undefined || chance.kind !== "had-chance") {
    return false;
  }
  return availableKib * 1024 < floorGb * 1_000_000_000;
}
