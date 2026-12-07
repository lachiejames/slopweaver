/**
 * Where the window's draw went, by worktree, by board row or by plan: Claude transcript usage and Codex passes,
 * side by side, each in its own provider's counters. The pure core of `session attribute`.
 *
 * The joins are `./attributionPlace.ts`; the accumulators and what a closed row carries, `./attributionFold.ts`.
 * Whatever a join cannot place lands in the explicit `unattributed` row with its reason counted — never dropped and
 * never guessed — so the rows always add up to the window's whole observed draw, which `reconciliation` re-checks
 * against totals folded independently of any key.
 *
 * Claude usage counts when its UTC day is in the window; a Codex pass counts whole when its `createdAtIso` falls in
 * `[sinceIso, untilIso)` — attempts are never split across midnight.
 *
 * Pure: records in, one report out.
 */
import type { CodexArtifactRecord } from "../codex/types.js";
import {
  type Accumulator,
  type AttributionTotals,
  addPass,
  addTranscript,
  closeAccumulator,
  countersOf,
  emptyAccumulator,
} from "./attributionFold.js";
import {
  type AttributionAxis,
  type AttributionKey,
  attributionLabel,
  type PassJoins,
  type Placement,
  placePass,
  placeTranscript,
  type SnapshotPreparer,
  type SpawnedSeat,
  transcriptSessionId,
} from "./attributionPlace.js";
import type { AttributionWindow } from "./attributionWindow.js";
import type { TranscriptSpend } from "./spendFold.js";

/** One row of the report. */
export interface AttributionRow extends AttributionTotals {
  readonly key: AttributionKey;
}

/**
 * How many contributions a join could not place, for one reason.
 *
 * @internal — reachable through {@link SessionAttributionReport.unattributedReasons}.
 */
export interface UnattributedReason {
  readonly source: "claude" | "codex";
  readonly reason: string;
  readonly count: number;
}

/** The whole report. */
export interface SessionAttributionReport {
  readonly axis: AttributionAxis;
  readonly window: AttributionWindow;
  /** Attributed rows by Claude units then passes, descending; the `unattributed` row always last. */
  readonly rows: readonly AttributionRow[];
  /** The window's draw folded with no key at all — what the rows must add up to. */
  readonly totals: AttributionTotals;
  readonly unattributedReasons: readonly UnattributedReason[];
  readonly reconciliation: {
    /** Every integer counter, turn, transcript and pass count over the rows equals the independent totals. */
    readonly exactCountersMatch: boolean;
    /** Total units minus the rows' summed units — floating-point association only, never a lost transcript. */
    readonly unitDelta: number;
  };
}

/**
 * Whether a pass record was created inside the window.
 *
 * @param record the pass record
 * @returns true when `createdAtIso` falls in `[sinceIso, untilIso)`
 */
export function passInWindow({ record, window }: { record: CodexArtifactRecord; window: AttributionWindow }): boolean {
  const at = Date.parse(record.createdAtIso);
  return at >= Date.parse(window.sinceIso) && at < Date.parse(window.untilIso);
}

/** The keyed accumulators, the unattributed one, and every reason a contribution went unplaced. */
class Ledger {
  readonly keyed = new Map<string, { readonly key: AttributionKey; readonly acc: Accumulator }>();
  readonly unattributed = emptyAccumulator();
  readonly reasons = new Map<string, UnattributedReason>();

  /** The accumulator a placement lands in, counting the reason when it is unplaced. */
  into({ placement, source }: { placement: Placement; source: "claude" | "codex" }): Accumulator {
    if ("unplaced" in placement) {
      const id = `${source}|${placement.unplaced}`;
      const seen = this.reasons.get(id);
      this.reasons.set(id, { count: seen === undefined ? 1 : seen.count + 1, reason: placement.unplaced, source });
      return this.unattributed;
    }
    const label = attributionLabel({ key: placement.key });
    const existing = this.keyed.get(label);
    if (existing !== undefined) {
      return existing.acc;
    }
    const acc = emptyAccumulator();
    this.keyed.set(label, { acc, key: placement.key });
    return acc;
  }

  /** The closed rows: attributed by Claude units then passes, descending, then label; unattributed last. */
  rows(): readonly AttributionRow[] {
    const attributed = [...this.keyed.values()]
      .map(({ key, acc }) => ({ ...closeAccumulator({ acc }), key }))
      .toSorted(
        (left, right) =>
          right.claude.units - left.claude.units ||
          right.codex.passes - left.codex.passes ||
          attributionLabel({ key: left.key }).localeCompare(attributionLabel({ key: right.key })),
      );
    return [...attributed, { ...closeAccumulator({ acc: this.unattributed }), key: { kind: "unattributed" } }];
  }
}

/** Each top-level transcript by the Claude session its file is named for. */
function sessionTranscriptsOf({
  transcripts,
}: {
  transcripts: readonly TranscriptSpend[];
}): ReadonlyMap<string, TranscriptSpend> {
  return new Map(
    transcripts.flatMap((transcript) => {
      const id = transcriptSessionId({ path: transcript.path });
      return id === undefined ? [] : [[id, transcript] as const];
    }),
  );
}

/** Whether the rows add up to the independent totals: every integer counter exactly, units to rounding. */
function reconcile({
  rows,
  totals,
}: {
  rows: readonly AttributionRow[];
  totals: AttributionTotals;
}): SessionAttributionReport["reconciliation"] {
  const summed = rows.map((row) => countersOf(row));
  const exactCountersMatch = countersOf(totals).every(
    (value, index) => summed.reduce((sum, counters) => sum + counters[index]!, 0) === value,
  );
  return {
    exactCountersMatch,
    unitDelta: totals.claude.units - rows.reduce((sum, row) => sum + row.claude.units, 0),
  };
}

/**
 * Attribute the window's Claude transcripts and Codex passes along one axis.
 *
 * @param axis what each row is keyed by
 * @param transcripts every transcript folded for the window (usage outside its days is ignored)
 * @param spawns every seat the session ledger spawned
 * @param passRecords every Codex pass record (those created outside the window are ignored)
 * @param threadPlans each Codex thread id's destination alias; only read for the `plan` axis
 * @param snapshotSessions a description-review snapshot's `repoRoot` to the Claude session that prepared it, or why
 *   none can be named
 * @param window the whole UTC days the report covers
 * @returns the report
 */
export function buildSessionAttribution({
  axis,
  transcripts,
  spawns,
  passRecords,
  threadPlans,
  snapshotSessions,
  window,
}: {
  axis: AttributionAxis;
  transcripts: readonly TranscriptSpend[];
  spawns: readonly SpawnedSeat[];
  passRecords: readonly CodexArtifactRecord[];
  threadPlans: ReadonlyMap<string, string>;
  snapshotSessions: ReadonlyMap<string, SnapshotPreparer>;
  window: AttributionWindow;
}): SessionAttributionReport {
  const days = new Set(window.days);
  const joins: PassJoins = {
    sessionTranscripts: sessionTranscriptsOf({ transcripts }),
    snapshotSessions,
    spawns,
    threadPlans,
  };
  const ledger = new Ledger();
  const whole = emptyAccumulator();
  for (const transcript of transcripts) {
    const usage = transcript.usage.filter((entry) => days.has(entry.day));
    if (usage.length > 0) {
      addTranscript({ into: whole, usage });
      const placement = placeTranscript({ axis, spawns, transcript });
      addTranscript({ into: ledger.into({ placement, source: "claude" }), usage });
    }
  }
  for (const record of passRecords.filter((one) => passInWindow({ record: one, window }))) {
    addPass({ into: whole, record });
    addPass({ into: ledger.into({ placement: placePass({ axis, joins, record }), source: "codex" }), record });
  }
  const rows = ledger.rows();
  const totals = closeAccumulator({ acc: whole });
  return {
    axis,
    reconciliation: reconcile({ rows, totals }),
    rows,
    totals,
    unattributedReasons: [...ledger.reasons.values()].toSorted(
      (left, right) => right.count - left.count || left.reason.localeCompare(right.reason),
    ),
    window,
  };
}
