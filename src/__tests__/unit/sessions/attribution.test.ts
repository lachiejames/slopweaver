/**
 * {@link buildSessionAttribution} — the seat a transcript or pass ran under (deepest directory, latest spawn at or
 * before it began, a boot's lag allowed), the description-review snapshot joined to the session that prepared it,
 * the Codex plan read off a pass's threads, the window's edges, and every unplaced contribution counted with its
 * reason so the rows add up to the totals.
 */
import { describe, expect, it } from "vitest";

import { buildSessionAttribution, type SessionAttributionReport } from "../../../sessions/attribution.js";
import {
  type AttributionAxis,
  attributionLabel,
  seatAt,
  transcriptSessionId,
} from "../../../sessions/attributionPlace.js";
import { passAt, spawnAt, transcriptAt } from "./attributionFixtures.js";

const A = "/w/wt/acme-a";
const B = "/w/wt/acme-b";

const WINDOW = {
  days: ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"],
  sinceIso: "2026-11-30T00:00:00.000Z",
  untilIso: "2026-12-07T00:00:00.000Z",
};

const SPAWNS = [
  spawnAt({ cwd: A, planAlias: "plan-1", slug: "acme-a", tsIso: "2026-12-05T09:00:00.000Z" }),
  spawnAt({ cwd: A, planAlias: "plan-2", slug: "acme-a", tsIso: "2026-12-05T12:00:00.000Z" }),
  spawnAt({ cwd: B, planAlias: undefined, slug: undefined, tsIso: "2026-12-04T00:00:00.000Z" }),
];

const TRANSCRIPTS = [
  // Opened a minute before its spawn row was written: the boot's lag, still that seat.
  transcriptAt({ cwd: A, openedIso: "2026-12-05T08:59:00.000Z", path: "/p/a/s1.jsonl" }),
  // Opened after the reseat, in a subdirectory: the reseat's plan.
  transcriptAt({ cwd: `${A}/src`, openedIso: "2026-12-05T13:00:00.000Z", path: "/p/a/s2.jsonl" }),
  transcriptAt({ cwd: A, openedIso: "2026-12-05T13:05:00.000Z", path: "/p/a/s2/subagents/agent-1.jsonl" }),
  transcriptAt({ cwd: B, openedIso: "2026-12-05T10:00:00.000Z", path: "/p/b/s4.jsonl" }),
  transcriptAt({ cwd: "/w/elsewhere", openedIso: "2026-12-05T10:00:00.000Z", path: "/p/e/s5.jsonl" }),
  // Usage only today: outside the window, so it is in no row at all.
  transcriptAt({ cwd: A, day: "2026-12-07", openedIso: "2026-12-07T01:00:00.000Z", path: "/p/a/s6.jsonl" }),
  // Opened an hour before any seat in its directory.
  transcriptAt({ cwd: A, openedIso: "2026-12-05T08:00:00.000Z", path: "/p/a/s7.jsonl" }),
];

const PASSES = [
  passAt({
    artifactId: "p1",
    createdAtIso: "2026-12-05T10:00:00.000Z",
    repoRoot: A,
    threads: [{ id: "th-1", measured: true }],
  }),
  // The window's end is exclusive and its start inclusive.
  passAt({
    artifactId: "p2",
    createdAtIso: "2026-12-07T00:00:00.000Z",
    repoRoot: A,
    threads: [{ id: "th-1", measured: true }],
  }),
  passAt({
    artifactId: "p3",
    createdAtIso: "2026-11-30T00:00:00.000Z",
    repoRoot: A,
    threads: [
      { id: "th-2", measured: true },
      { id: "th-3", measured: false },
    ],
  }),
  passAt({
    artifactId: "p4",
    createdAtIso: "2026-12-05T14:00:00.000Z",
    repoRoot: "/h/prep/x/repo",
    threads: [{ id: null, measured: false }],
  }),
  passAt({
    artifactId: "p5",
    createdAtIso: "2026-12-05T14:00:00.000Z",
    repoRoot: "/h/prep/y/repo",
    threads: [{ id: "th-5", measured: true }],
  }),
];

const THREAD_PLANS = new Map([
  ["th-1", "codex-1"],
  ["th-2", "codex-1"],
  ["th-3", "codex-2"],
  ["th-5", "codex-2"],
]);

const SNAPSHOTS = new Map([
  ["/h/prep/x/repo", { session: "s2" }],
  ["/h/prep/y/repo", { unplaced: "its review snapshot was reaped and no receipt names who prepared it" }],
]);

/** The report along one axis over the shared fixture. */
function along({ axis }: { axis: AttributionAxis }): SessionAttributionReport {
  return buildSessionAttribution({
    axis,
    passRecords: PASSES,
    snapshotSessions: SNAPSHOTS,
    spawns: SPAWNS,
    threadPlans: THREAD_PLANS,
    transcripts: TRANSCRIPTS,
    window: WINDOW,
  });
}

/** Each row as `[label, transcripts, passes]`. */
function shape({ report }: { report: SessionAttributionReport }): readonly (readonly [string, number, number])[] {
  return report.rows.map(
    (row) => [attributionLabel({ key: row.key }), row.claude.transcripts, row.codex.passes] as const,
  );
}

describe("buildSessionAttribution by row", () => {
  it("credits each transcript and pass to the seat live when it began, its snapshot's preparer included", () => {
    const report = along({ axis: "row" });
    expect(shape({ report })).toEqual([
      ["acme-a", 3, 2],
      ["unattributed", 3, 2],
    ]);
    expect(report.rows[0]!.claude.units).toBe(450);
    expect(report.rows[0]!.codex).toEqual({
      completePasses: 1,
      measuredSubtotal: {
        cache_write_input_tokens: 0,
        cached_input_tokens: 600,
        input_tokens: 1000,
        output_tokens: 50,
        reasoning_output_tokens: 20,
      },
      partialPasses: 0,
      passes: 2,
      unmeasuredPasses: 1,
    });
    const after = "every seat in its directory was spawned more than two minutes after it began";
    expect(report.unattributedReasons).toEqual([
      { count: 1, reason: after, source: "claude" },
      { count: 1, reason: after, source: "codex" },
      { count: 1, reason: "its review snapshot was reaped and no receipt names who prepared it", source: "codex" },
      { count: 1, reason: "its seat was spawned for no board row", source: "claude" },
      { count: 1, reason: "no seat was spawned in its directory", source: "claude" },
    ]);
  });

  it("adds up to totals folded with no key, and leaves out what falls outside the window", () => {
    const report = along({ axis: "row" });
    expect(report.totals.claude.transcripts).toBe(6);
    expect(report.totals.claude.units).toBe(900);
    expect(report.totals.codex.passes).toBe(4);
    expect(report.reconciliation).toEqual({ exactCountersMatch: true, unitDelta: 0 });
  });
});

describe("buildSessionAttribution by plan", () => {
  it("reads a Claude plan off the seat's spawn and a Codex plan off every thread a pass ran", () => {
    const report = along({ axis: "plan" });
    expect(shape({ report })).toEqual([
      ["claude plan-2", 2, 0],
      ["claude plan-1", 1, 0],
      ["codex codex-1", 0, 1],
      ["codex codex-2", 0, 1],
      ["unattributed", 3, 2],
    ]);
    expect(report.unattributedReasons.map((reason) => [reason.source, reason.reason])).toEqual([
      ["claude", "every seat in its directory was spawned more than two minutes after it began"],
      ["claude", "its seat's spawn recorded no plan"],
      ["codex", "its threads sit in more than one Codex store"],
      ["codex", "no attempt reached a thread"],
      ["claude", "no seat was spawned in its directory"],
    ]);
  });
});

describe("buildSessionAttribution by worktree", () => {
  it("keys each recorded directory as spelled, a review snapshot's pass under its preparer's", () => {
    const report = along({ axis: "worktree" });
    expect(shape({ report })).toEqual([
      [A, 3, 2],
      [`${A}/src`, 1, 1],
      ["/w/elsewhere", 1, 0],
      [B, 1, 0],
      ["unattributed", 0, 1],
    ]);
  });

  it("always carries the unattributed row, even with nothing in the window", () => {
    const report = buildSessionAttribution({
      axis: "worktree",
      passRecords: [],
      snapshotSessions: new Map(),
      spawns: [],
      threadPlans: new Map(),
      transcripts: [],
      window: WINDOW,
    });
    expect(shape({ report })).toEqual([["unattributed", 0, 0]]);
    expect(report.reconciliation).toEqual({ exactCountersMatch: true, unitDelta: 0 });
  });
});

describe("seatAt", () => {
  it("prefers the deepest spawned directory over an ancestor's later spawn", () => {
    const seat = seatAt({
      atIso: "2026-12-05T15:00:00.000Z",
      cwd: `${A}/pkg`,
      spawns: [
        spawnAt({ cwd: "/w/wt", planAlias: "plan-9", slug: "parent", tsIso: "2026-12-05T14:00:00.000Z" }),
        spawnAt({ cwd: A, planAlias: "plan-1", slug: "acme-a", tsIso: "2026-12-05T09:00:00.000Z" }),
      ],
    });
    expect(seat).toEqual(spawnAt({ cwd: A, planAlias: "plan-1", slug: "acme-a", tsIso: "2026-12-05T09:00:00.000Z" }));
  });

  it("judges a pass by when it began, never by when its record was written", () => {
    const report = buildSessionAttribution({
      axis: "row",
      passRecords: [
        passAt({
          artifactId: "late",
          createdAtIso: "2026-12-05T10:10:00.000Z",
          repoRoot: "/w/late",
          startedAtIso: "2026-12-05T10:00:00.000Z",
          threads: [{ id: "t", measured: true }],
        }),
      ],
      snapshotSessions: new Map(),
      spawns: [spawnAt({ cwd: "/w/late", planAlias: "plan-1", slug: "acme-late", tsIso: "2026-12-05T10:09:00.000Z" })],
      threadPlans: new Map(),
      transcripts: [],
      window: WINDOW,
    });
    expect(shape({ report })).toEqual([["unattributed", 0, 1]]);
    expect(report.unattributedReasons[0]!.reason).toBe(
      "every seat in its directory was spawned more than two minutes after it began",
    );
  });

  it("names no seat for a transcript with no timestamp", () => {
    expect(seatAt({ atIso: null, cwd: A, spawns: SPAWNS })).toEqual({
      unplaced: "it carries no timestamp to pick its seat by",
    });
  });
});

describe("transcriptSessionId", () => {
  it("reads a top-level transcript's session and none from a subagent's", () => {
    expect(transcriptSessionId({ path: "/p/a/s2.jsonl" })).toBe("s2");
    expect(transcriptSessionId({ path: "/p/a/s2/subagents/agent-1.jsonl" })).toBeUndefined();
  });
});
