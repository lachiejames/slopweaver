/**
 * The one document `session watch --json-report` prints, apart from the rows it carries (`./watchReport.ts`): the
 * shape a recorder stores and the console's Fleet page reads back. Pure.
 */
import type { SupervisorPinDisposition } from "./supervisorPinStore.js";
import type { SessionWatchReport, SessionWatchRow } from "./watchReport.js";

/**
 * The document `session watch --json-report` prints: the rows, what was collapsed out of them, and when.
 *
 * A second machine shape beside `--json`'s bare row array rather than a change to it, because callers join
 * that array to `cmux list --json` as it stands. This one exists for a consumer that must RECORD the reading
 * — `supervisor tick-draft` — and so needs the suppressed count, which `--json` sends to stderr, and the
 * instant, which a redirected file does not otherwise carry. `suppressedOldestQuietMinutes` is `null` rather
 * than omitted when nothing was collapsed, so the key is present in every document.
 *
 * `diagnostics` carries what the drain KNOWS it could not see — a cmux inventory that would not read, an
 * event cursor that had aged out of the retained buffer — because both are printed to stderr and a redirected
 * document without them is indistinguishable from a complete read: `{rows: [], suppressed: 0}` reads as a
 * quiet fleet either way. A recorder takes a non-empty list as a partial reading rather than a clean one.
 *
 * `supervisorPin` is what the strict read of the supervisor pin record came to, the one read every row's `manager`
 * was marked from. No row marked `manager` cannot tell a fleet with no supervisor from one whose recorded chair has
 * no row here, so the console's Fleet page reads this field to say which (`site/lib/noSupervisorBand.ts`).
 *
 * @param report the rows to print and what was collapsed out of them
 * @param observedAtIso the instant the rows were judged at
 * @param diagnostics what this drain could not see, each in the words it reported
 * @param supervisorPin the pin record's disposition: recorded, absent, or present and unreadable
 * @returns the document to serialise
 */
export function sessionWatchReportDocument({
  report,
  observedAtIso,
  diagnostics,
  supervisorPin,
}: {
  report: SessionWatchReport;
  observedAtIso: string;
  diagnostics: readonly string[];
  supervisorPin: SupervisorPinReading;
}): {
  readonly observedAtIso: string;
  readonly rows: readonly SessionWatchRow[];
  readonly suppressed: number;
  readonly suppressedOldestQuietMinutes: number | null;
  readonly diagnostics: readonly string[];
  readonly supervisorPin: SupervisorPinReading;
} {
  return {
    diagnostics,
    observedAtIso,
    rows: report.rows,
    supervisorPin,
    suppressed: report.suppressed,
    suppressedOldestQuietMinutes: oldestSuppressedOrNull({ minutes: report.suppressedOldestQuietMinutes }),
  };
}

/** The supervisor pin record as a watch report names it: the strict disposition's kind, a record read as `recorded`. */
export type SupervisorPinReading = "recorded" | "absent" | "unreadable";

/**
 * The report's word for a strict pin read.
 *
 * @param disposition the pin record, read strictly so an unreadable one is never taken for absence
 * @returns `recorded`, `absent` or `unreadable`
 */
export function supervisorPinReadingOf({
  disposition,
}: {
  disposition: SupervisorPinDisposition;
}): SupervisorPinReading {
  if (disposition.kind === "pin") {
    return "recorded";
  }
  return disposition.kind;
}

/** The oldest suppressed row's quiet minutes for the document, whose key is present even when nothing collapsed. */
function oldestSuppressedOrNull({ minutes }: { minutes: number | undefined }): number | null {
  if (minutes === undefined) {
    return null;
  }
  return minutes;
}
