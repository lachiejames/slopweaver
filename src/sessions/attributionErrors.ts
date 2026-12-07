/**
 * Why `session attribute` could not report: a caller's flags it refuses before reading anything, or a read that failed.
 * The verb branches on `code` for its exit — `READ_FAILED` is 1, every other code a usage refusal, 2 — and prints
 * `message`.
 */

/** `--days` and `--since` were both given. */
interface WindowFlagsConflictError {
  readonly code: "WINDOW_FLAGS_CONFLICT";
  readonly message: string;
}

/** `--since` is not an instant. */
interface SinceUnreadableError {
  readonly code: "SINCE_UNREADABLE";
  readonly message: string;
  readonly since: string;
}

/** `--since` is an instant, but not a UTC midnight. */
interface SinceNotMidnightError {
  readonly code: "SINCE_NOT_MIDNIGHT";
  readonly message: string;
  readonly since: string;
}

/** `--since` names today's UTC midnight or later, so the window holds no whole day. */
interface SinceNotPastError {
  readonly code: "SINCE_NOT_PAST";
  readonly message: string;
  readonly since: string;
}

/** `--days` is not a whole number of at least one. */
interface DaysTooFewError {
  readonly code: "DAYS_TOO_FEW";
  readonly message: string;
  readonly days: number;
}

/** `--by` is missing or names no axis. */
interface AxisUnknownError {
  readonly code: "AXIS_UNKNOWN";
  readonly message: string;
}

/** The verb was given a positional argument, or a flag its parser refused. */
interface FlagsRefusedError {
  readonly code: "FLAGS_REFUSED";
  readonly message: string;
}

/** A source the report needs did not read. */
interface ReadFailedError {
  readonly code: "READ_FAILED";
  readonly message: string;
  readonly source: string;
}

/** Every way `session attribute` stops. */
export type AttributionError =
  | WindowFlagsConflictError
  | SinceUnreadableError
  | SinceNotMidnightError
  | SinceNotPastError
  | DaysTooFewError
  | AxisUnknownError
  | FlagsRefusedError
  | ReadFailedError;

/** The one way each {@link AttributionError} is built. */
export const AttributionErrors = {
  axisUnknown: ({ by, axes }: { by: string | undefined; axes: readonly string[] }): AxisUnknownError => ({
    code: "AXIS_UNKNOWN",
    message: `--by must be one of ${axes.join("|")}, got ${JSON.stringify(by)}`,
  }),
  daysTooFew: ({ days }: { days: number }): DaysTooFewError => ({
    code: "DAYS_TOO_FEW",
    days,
    message: `--days must be a whole number of at least 1, got ${String(days)}`,
  }),
  flagsRefused: ({ problems }: { problems: readonly string[] }): FlagsRefusedError => ({
    code: "FLAGS_REFUSED",
    message: problems.join("; "),
  }),
  readFailed: ({ source, detail }: { source: string; detail: string }): ReadFailedError => ({
    code: "READ_FAILED",
    message: `${source} did not read: ${detail}`,
    source,
  }),
  sinceNotMidnight: ({ since }: { since: string }): SinceNotMidnightError => ({
    code: "SINCE_NOT_MIDNIGHT",
    message:
      `--since must be a UTC midnight (e.g. 2026-12-01T00:00:00Z), got ${JSON.stringify(since)}: Claude usage is ` +
      "counted per whole UTC day, so a mid-day start would cover a different span of each model host",
    since,
  }),
  sinceNotPast: ({ since, untilIso }: { since: string; untilIso: string }): SinceNotPastError => ({
    code: "SINCE_NOT_PAST",
    message: `--since must be before today's UTC midnight (${untilIso}), got ${JSON.stringify(since)}`,
    since,
  }),
  sinceUnreadable: ({ since }: { since: string }): SinceUnreadableError => ({
    code: "SINCE_UNREADABLE",
    message: `--since must be an ISO instant, got ${JSON.stringify(since)}`,
    since,
  }),
  windowFlagsConflict: (): WindowFlagsConflictError => ({
    code: "WINDOW_FLAGS_CONFLICT",
    message: "--days and --since both name the window's start; give one",
  }),
} as const;
