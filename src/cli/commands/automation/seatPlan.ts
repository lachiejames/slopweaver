/**
 * The pure planning half of `slopweaver automation seat` (`./seat.ts`): which due rows one seat takes.
 */
import type { DueAskReport, DueAskRow } from "../../../live/automation/dueReport.js";
import type { UnseatableRow } from "./seatRefusals.js";

/** The rows one seat would hand to one session, the rows it passed over, and the board slug. */
export interface SeatPlan {
  readonly rows: readonly DueAskRow[];
  /** Unseatable rows ranked ahead of the last seated row — the ones stepped past to fill the limit. */
  readonly skipped: readonly UnseatableRow[];
  readonly slug: string;
}

/**
 * Which rows a seat takes, in the order the due report already ranked them.
 *
 * Only ACTIONABLE spawn-shaped rows: a row already claimed is somebody's session's, a row whose cadence will
 * not parse cannot be claimed at all, and a run-here row is not a seating decision — the supervisor runs
 * that one in its own tick. The report has already ordered rows most-overdue first, so a bound is a prefix
 * of a ranking rather than an arbitrary slice.
 *
 * A row the ledger will NOT hand its firing over for is stepped past, not seated, and the next due row
 * fills its place. That refusal used to abort the whole seat. MEASURED, on one chair's seats:
 * `--limit 10` was refused three times in one hour on the first row of its prefix while 25 due rows behind
 * it went unserved for over three hours.
 *
 * `recipeId` narrows it to ONE row, for the same reason `run-due --recipe` exists and one more that is its
 * own: a row less overdue than forty resyncs is unreachable through a prefix, and two rows that each drive
 * the owner's ONE CHROME must not be handed to a single session — MEASURED, two browser-walk seats
 * contended for it and every navigation read ETIMEDOUT. A digest row carrying `shots` is one of those rows.
 *
 * Pure.
 *
 * @param report the due report, as `automation due` composes it
 * @param unseatable the actionable spawn-shaped rows the ledger will refuse, by recipe id
 * @param limit how many rows this seat takes
 * @param id the token the slug is made unique with
 * @param recipeId the one row to seat, or `null` for the prefix of the ranking
 * @returns the rows to seat, the rows passed over, and the board slug to write them under
 */
export function planSeat({
  report,
  unseatable,
  limit,
  id,
  recipeId,
}: {
  readonly report: DueAskReport;
  readonly unseatable: ReadonlyMap<string, UnseatableRow>;
  readonly limit: number;
  readonly id: string;
  readonly recipeId: string | null;
}): SeatPlan {
  const seatable = report.rows.filter((row) => row.actionable && row.shape === "spawn");
  const named = recipeId === null ? seatable : seatable.filter((row) => row.recipeId === recipeId);
  const rows: DueAskRow[] = [];
  const skipped: UnseatableRow[] = [];
  for (const row of named) {
    if (rows.length === limit) {
      break;
    }
    const refused = unseatable.get(row.recipeId);
    if (refused === undefined) {
      rows.push(row);
      continue;
    }
    skipped.push(refused);
  }
  return { rows, skipped, slug: `automations-seat-${id.slice(0, 8)}` };
}
