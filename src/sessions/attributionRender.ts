/**
 * `session attribute`'s text: the window and whether the read was whole first, then each model host's total, then one
 * line per row, the unattributed row and why it holds what it holds, and the reconciliation.
 *
 * Claude is shown in model-weighted units (`./modelWeight.ts`) and its output tokens; Codex in passes and its measured
 * output tokens. No line adds a Claude counter to a Codex one, or one counter to another.
 *
 * Pure.
 */
import type { AttributionRow, SessionAttributionReport } from "./attribution.js";
import { attributionLabel } from "./attributionPlace.js";
import { compactTokens } from "./sessionCost.js";

/** What the read could not see, and what it saw but is worth saying. */
export interface AttributionCoverage {
  /** Each makes the report INCOMPLETE: draw that exists and is not in any row. */
  readonly gaps: readonly string[];
  /** Said beside the report without making it incomplete. */
  readonly notes: readonly string[];
}

/** How wide the label column is. */
const LABEL_WIDTH = 56;

/** Index units, compactly, always labelled — never a currency. */
function units({ value }: { value: number }): string {
  return `${compactTokens({ count: Math.round(value) })}u`;
}

/** A share of a whole, as a whole percentage; `-` when the whole is zero. */
function share({ part, whole }: { part: number; whole: number }): string {
  if (whole === 0) {
    return "-";
  }
  return `${String(Math.round((part / whole) * 100))}%`;
}

/** A label cut to the column, keeping its END, where a worktree path's distinguishing part sits. */
function labelCell({ label }: { label: string }): string {
  if (label.length <= LABEL_WIDTH) {
    return label.padEnd(LABEL_WIDTH);
  }
  return `…${label.slice(label.length - LABEL_WIDTH + 1)}`;
}

/** One row as a table line. */
function rowLine({ row, totalUnits }: { row: AttributionRow; totalUnits: number }): string {
  return [
    labelCell({ label: attributionLabel({ key: row.key }) }),
    units({ value: row.claude.units }).padStart(8),
    share({ part: row.claude.units, whole: totalUnits }).padStart(5),
    String(row.claude.transcripts).padStart(6),
    compactTokens({ count: row.claude.usage.outputTokens }).padStart(8),
    String(row.codex.passes).padStart(7),
    compactTokens({ count: row.codex.measuredSubtotal.output_tokens }).padStart(9),
  ].join("  ");
}

/** The lines above the table: window, completeness, notes, and each model host's whole. */
function headLines({
  report,
  coverage,
}: {
  report: SessionAttributionReport;
  coverage: AttributionCoverage;
}): readonly string[] {
  const { claude, codex } = report.totals;
  const unpriced = claude.excludedModels.length === 0 ? "" : ` (no weight for ${claude.excludedModels.join(", ")})`;
  const floor = codex.partialPasses + codex.unmeasuredPasses > 0 ? " (a floor)" : "";
  return [
    `session attribute by ${report.axis} · ${String(report.window.days[0])} to ${String(report.window.days.at(-1))} (${String(report.window.days.length)} whole UTC days, today left out)`,
    coverage.gaps.length === 0
      ? "COMPLETE: every transcript and pass record in the window was read"
      : `INCOMPLETE: the totals are what was observed, not the fleet's whole draw — ${coverage.gaps.join("; ")}`,
    ...coverage.notes.map((note) => `note: ${note}`),
    `claude: ${units({ value: claude.units })} over ${String(claude.transcripts)} transcripts, ${share({ part: claude.coveredTurns, whole: claude.totalTurns })} of ${String(claude.totalTurns)} turns priced${unpriced}; ${compactTokens({ count: claude.usage.outputTokens })} output tokens`,
    `codex: ${String(codex.passes)} passes (${String(codex.completePasses)} measured, ${String(codex.partialPasses)} partly, ${String(codex.unmeasuredPasses)} not at all); ${compactTokens({ count: codex.measuredSubtotal.output_tokens })} output tokens measured${floor}`,
    "",
    [
      report.axis.padEnd(LABEL_WIDTH),
      "claude".padStart(8),
      "share".padStart(5),
      "trans".padStart(6),
      "out tok".padStart(8),
      "passes".padStart(7),
      "codex out".padStart(9),
    ].join("  "),
  ];
}

/** The rows past the limit, as one line that keeps their sums. */
function foldedLine({ folded }: { folded: readonly AttributionRow[] }): readonly string[] {
  if (folded.length === 0) {
    return [];
  }
  const foldedUnits = folded.reduce((sum, row) => sum + row.claude.units, 0);
  const foldedPasses = folded.reduce((sum, row) => sum + row.codex.passes, 0);
  return [
    `… ${String(folded.length)} more rows: ${units({ value: foldedUnits })}, ${String(foldedPasses)} passes (--limit or --json for all)`,
  ];
}

/**
 * The report as text lines.
 *
 * @param report the folded report
 * @param coverage what the read could not see
 * @param limit how many attributed rows to print before folding the rest into one line
 * @returns the lines
 */
export function renderSessionAttribution({
  report,
  coverage,
  limit,
}: {
  report: SessionAttributionReport;
  coverage: AttributionCoverage;
  limit: number;
}): readonly string[] {
  const totalUnits = report.totals.claude.units;
  const attributed = report.rows.filter((row) => row.key.kind !== "unattributed");
  const unattributed = report.rows.filter((row) => row.key.kind === "unattributed");
  const reasons =
    report.unattributedReasons.length === 0
      ? []
      : [
          "",
          "unattributed, because:",
          ...report.unattributedReasons.map(
            (reason) => `  ${reason.source.padEnd(6)} ${String(reason.count).padStart(6)}  ${reason.reason}`,
          ),
        ];
  const reconciliation = report.reconciliation.exactCountersMatch
    ? `the rows add up to the totals exactly (weighted-unit rounding ${report.reconciliation.unitDelta.toFixed(3)}u)`
    : "THE ROWS DO NOT ADD UP TO THE TOTALS — a fold dropped or doubled something; trust neither";
  return [
    ...headLines({ coverage, report }),
    ...attributed.slice(0, limit).map((row) => rowLine({ row, totalUnits })),
    ...foldedLine({ folded: attributed.slice(limit) }),
    ...unattributed.map((row) => rowLine({ row, totalUnits })),
    ...reasons,
    "",
    reconciliation,
  ];
}
