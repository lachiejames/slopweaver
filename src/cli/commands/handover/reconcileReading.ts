/**
 * The `--json` half of `handover reconcile --json [--record-reading <by>]`: who takes the reading, the one document
 * that is printed and, when asked, appended to the readings ledger as `handover reconcile` — the reading the Fleet
 * page joins its seats to with `reading last --producer "handover reconcile"` — and the exit a recorded run ends on.
 *
 * Two actors record it: the supervisor tick, which ledgers the child's stdout itself, and the Fleet page's opening
 * refresh, whose sync row runs `--json --record-reading sync-now` (`site/lib/syncVerbs.ts`). The verb walks the
 * board, the live cmux workspaces and the local ledgers, and writes nothing but that append, which is why the page
 * may take it once per opening; its 8.6s and two-megabyte document are why no page polls it.
 */
import { err, ok, type Result } from "#lib/result.js";

import { type BoardRow } from "../../../handover/rank.js";
import { type Reconciliation } from "../../../handover/reconcile.js";
import { type ReleasedRowsRead } from "../../../handover/releasedRows.js";
import { unsetFieldAsNull } from "../../../lib/absent.js";
import { logger } from "../../../lib/logger.js";
import type { PrintedReadingAppend, PrintedReadingOutput } from "../../../readings/printedReading.js";
import { recordReading } from "../../../readings/store.js";
import { type IntakeReport } from "../../../supervisor/intake.js";
import type { VoiceRelayIntake } from "../../../talk/relayIntake.js";
import type { ParsedFlags } from "../../parseFlags.js";
import { selfRecordedExit, selfRecordedOutputOf } from "../../selfRecordedExit.js";
import { outcomeFields, type ReconciledCoverage } from "./reconcileOutcomes.js";
import { type FleetSource, fullIntakeClause } from "./reconcilePrint.js";
import { type BoardHolds } from "./reconcileRows.js";

/** The producer the reading files under — the verb words `reading last --producer "handover reconcile"` reads. */
const HANDOVER_RECONCILE_PRODUCER = "handover reconcile";

/** `--record-reading` given without `--json`: the document recorded is the `--json` one, so there is none to record. */
export interface RecordNeedsJsonError {
  readonly code: "RECORD_NEEDS_JSON";
  readonly message: string;
}

/** Every way asking `handover reconcile` for a reading is refused before the board is scanned. */
export type ReconcileReadingError = RecordNeedsJsonError;

/** The factories for {@link ReconcileReadingError}. */
export const ReconcileReadingErrors = {
  recordNeedsJson: (): RecordNeedsJsonError => ({
    code: "RECORD_NEEDS_JSON",
    message: "--record-reading records the JSON reconciliation, so it needs --json",
  }),
} as const;

/**
 * Who takes the reading, refusing `--record-reading` without `--json` before the board is scanned.
 *
 * @param values the parsed flag values
 * @returns the `--record-reading` value, `undefined` when the flag was absent, or the one refusal
 */
export function reconcileRecordReadingBy({
  values,
}: {
  values: ParsedFlags["values"];
}): Result<string | undefined, ReconcileReadingError> {
  const flag = values["record-reading"];
  if (typeof flag !== "string") {
    return ok(undefined);
  }
  if (values["json"] !== true) {
    return err(ReconcileReadingErrors.recordNeedsJson());
  }
  return ok(flag);
}

/**
 * The `--json` document's text and, under `--record-reading`, its append — one serialisation for both, observed at
 * the instant the board was reconciled at.
 *
 * @param document the whole reconciliation document
 * @param recordReadingBy who takes the reading, or `undefined` for a plain print
 * @param home the state home the board was read under, where it is recorded too
 * @param nowIso the instant the reconciliation was composed at
 * @param recordedAtIso the append instant
 * @returns the text to print and the append, if any
 */
export function reconcileJsonOutputOf({
  document,
  recordReadingBy,
  home,
  nowIso,
  recordedAtIso,
}: {
  document: unknown;
  recordReadingBy: string | undefined;
  home: string;
  nowIso: string;
  recordedAtIso: string;
}): PrintedReadingOutput {
  return selfRecordedOutputOf({
    by: recordReadingBy,
    document,
    home,
    observedAtIso: nowIso,
    producer: HANDOVER_RECONCILE_PRODUCER,
    recordedAtIso,
  });
}

/**
 * The board holds as `--json` fields, every list sorted so two runs over the same board print the same bytes.
 *
 * @returns the hold fields of the JSON document
 */
function holdFields({ holds }: { holds: BoardHolds }): Record<string, unknown> {
  return {
    disconnectedRows: [...holds.disconnected.held.entries()]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([path, row]) => ({ needs: row.needs, path, slug: row.slug })),
    // `null` when the secrets store listed, so a present key always says whether the hold could look.
    disconnectedUnread: unsetFieldAsNull({ key: "unread", record: holds.disconnected }),
    repolessRows: holds.repoless,
    duplicateRecipeFailures: holds.duplicateRecipeFailures,
    repolessUrgentRows: holds.repolessUrgent,
    sharedSlugs: holds.sharedSlugs,
    supersededSupervisors: [...holds.supersession.superseded].toSorted(),
    supersessionUnresolved: holds.supersession.unresolved,
    trunkMovedRows: [...holds.trunkMoved.held.entries()]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([path, row]) => ({ moves: row.moves, path, slug: row.slug })),
    trunkPullsUnchecked: holds.trunkMoved.pullsUnchecked,
    trunkUnread: holds.trunkMoved.unread,
  };
}

/**
 * Print the reconciliation as its `--json` document, the intake sentence its own field, and hand back the append
 * that exact text carries under `--record-reading`.
 *
 * @param recording who takes the reading, where it is recorded, and the instant the board was reconciled at
 * @param released the open runs a session deliberately let go of — `../../../handover/releasedRows.ts`
 * @returns the append the print carried, or `undefined` when no reading was asked for
 */
export function printReconcileJson({
  coverage,
  holds,
  intake,
  ranked,
  recording,
  released,
  result,
  source,
  voice,
}: {
  coverage: ReconciledCoverage;
  holds: BoardHolds;
  intake: IntakeReport;
  ranked: readonly BoardRow[];
  recording: { readonly by: string | undefined; readonly home: string; readonly nowIso: string };
  released: ReleasedRowsRead;
  result: Reconciliation;
  source: FleetSource;
  voice: VoiceRelayIntake;
}): PrintedReadingAppend | undefined {
  const output = reconcileJsonOutputOf({
    document: {
      ...result,
      intake,
      intakeClause: fullIntakeClause({ intake, voice }),
      ...outcomeFields({ coverage }),
      rankedCount: ranked.length,
      source,
      releasedRows: released,
      ...holdFields({ holds }),
      voiceRelayIntake: voice,
    },
    home: recording.home,
    nowIso: recording.nowIso,
    recordReadingBy: recording.by,
    recordedAtIso: new Date().toISOString(),
  });
  logger.out({ line: output.text });
  return output.append;
}

/**
 * The exit a run ends on: its diagnostic verdict with nothing asked recorded, 0 once the append landed, 1 when the
 * ledger refused it — said on stderr, after the document was already printed.
 *
 * @param append the append the print carried, or `undefined` when no reading was asked for
 * @param verdictExit the exit the reconciliation's own finding gives
 * @returns the process exit code
 */
export function reconcileExit({
  append,
  verdictExit,
}: {
  append: PrintedReadingAppend | undefined;
  verdictExit: number;
}): number {
  return selfRecordedExit({
    append,
    onRefused: (error) => {
      logger.error({ msg: `handover reconcile: the reading was not recorded — ${error.message}` });
    },
    recordReading: (input) => recordReading({ ...input }),
    verdictExit,
  });
}
