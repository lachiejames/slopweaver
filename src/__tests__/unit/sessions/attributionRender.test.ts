/**
 * {@link renderSessionAttribution} — completeness first, each provider in its own counters, rows past the limit
 * folded into one line that keeps their sums, and the unattributed row with its reasons last.
 */
import { describe, expect, it } from "vitest";

import { buildSessionAttribution } from "../../../sessions/attribution.js";
import { renderSessionAttribution } from "../../../sessions/attributionRender.js";
import { passAt, spawnAt, transcriptAt } from "./attributionFixtures.js";

const WINDOW = {
  days: ["2026-12-05", "2026-12-06"],
  sinceIso: "2026-12-05T00:00:00.000Z",
  untilIso: "2026-12-07T00:00:00.000Z",
};

const REPORT = buildSessionAttribution({
  axis: "row",
  passRecords: [
    passAt({
      artifactId: "p1",
      createdAtIso: "2026-12-05T10:00:00.000Z",
      repoRoot: "/w/a",
      threads: [{ id: "t1", measured: true }],
    }),
    passAt({
      artifactId: "p2",
      createdAtIso: "2026-12-05T10:00:00.000Z",
      repoRoot: "/w/z",
      threads: [{ id: "t2", measured: false }],
    }),
  ],
  snapshotSessions: new Map(),
  spawns: [
    spawnAt({ cwd: "/w/a", planAlias: "plan-1", slug: "acme-a", tsIso: "2026-12-05T09:00:00.000Z" }),
    spawnAt({ cwd: "/w/b", planAlias: "plan-1", slug: "acme-b", tsIso: "2026-12-05T09:00:00.000Z" }),
  ],
  threadPlans: new Map(),
  transcripts: [
    transcriptAt({ cwd: "/w/a", openedIso: "2026-12-05T09:00:01.000Z", path: "/p/a.jsonl" }),
    transcriptAt({ cwd: "/w/b", openedIso: "2026-12-05T09:00:01.000Z", path: "/p/b.jsonl" }),
  ],
  window: WINDOW,
});

describe("renderSessionAttribution", () => {
  it("prints the whole report, folding rows past the limit into one line that keeps their sums", () => {
    const lines = renderSessionAttribution({
      coverage: { gaps: [], notes: ["3 Codex pass(es) predate the pass record"] },
      limit: 1,
      report: REPORT,
    }).map((line) => line.replace(/\s+/g, " ").trimEnd());
    expect(lines).toEqual([
      "session attribute by row · 2026-12-05 to 2026-12-06 (2 whole UTC days, today left out)",
      "COMPLETE: every transcript and pass record in the window was read",
      "note: 3 Codex pass(es) predate the pass record",
      "claude: 300u over 2 transcripts, 100% of 4 turns priced; 20 output tokens",
      "codex: 2 passes (1 measured, 0 partly, 1 not at all); 50 output tokens measured (a floor)",
      "",
      "row claude share trans out tok passes codex out",
      "acme-a 150u 50% 1 10 1 50",
      "… 1 more rows: 150u, 0 passes (--limit or --json for all)",
      "unattributed 0u 0% 0 0 1 0",
      "",
      "unattributed, because:",
      " codex 1 no seat was spawned in its directory",
      "",
      "the rows add up to the totals exactly (weighted-unit rounding 0.000u)",
    ]);
  });

  it("opens INCOMPLETE with every gap when the read could not see everything", () => {
    const lines = renderSessionAttribution({
      coverage: { gaps: ["a", "b"], notes: [] },
      limit: 10,
      report: REPORT,
    });
    expect(lines[1]).toBe("INCOMPLETE: the totals are what was observed, not the fleet's whole draw — a; b");
  });
});
