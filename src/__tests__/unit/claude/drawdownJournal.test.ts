/**
 * The drawdown journal.
 *
 * The parse tests are in-memory lines only. The store tests run the real port over an in-memory table, importing
 * the retired file from a `mkdtempSync` home passed explicitly — never the ambient `$SLOPWEAVER_HOME`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claudeErrorLines } from "../../../claude/claudeErrors.js";
import type { DrawdownIncident, DrawdownSample, DrawdownTrigger } from "../../../claude/drawdownAnomaly.js";
import {
  admitDrawdownInvestigation,
  type DrawdownJournalEvent,
  parseDrawdownJournalLine,
  samplesOf,
} from "../../../claude/drawdownJournal.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import {
  DRAWDOWN_FIXTURE_OUTAGE,
  memoryClaudeDrawdownJournalPort,
  memoryDrawdownStore,
  unavailableClaudeDrawdownJournalPort,
} from "../../claudeDrawdownJournalFixture.js";

const SAMPLE: DrawdownSample = {
  kind: "sample",
  observedAtIso: "2026-09-10T12:00:00.000Z",
  planAlias: "plan-a",
  resetAtIso: "2026-09-10T18:00:00.000Z",
  schemaVersion: 1,
  utilization: 0.25,
  window: "five-hour",
};

const TRIGGER: DrawdownTrigger = {
  baselineFractionPerHour: 0.01,
  currentFractionPerHour: 0.3,
  maturity: "ready",
  planAlias: "plan-a",
  ratio: 30,
  resetAtIso: "2026-09-10T18:00:00.000Z",
  window: "five-hour",
};

const INCIDENT: DrawdownIncident = {
  incidentId: "plan-a:five-hour:2026-09-10T18:00:00.000Z",
  observedAtIso: "2026-09-10T12:30:00.000Z",
  triggers: [TRIGGER],
};

describe("parseDrawdownJournalLine", () => {
  it("round-trips a sample", () => {
    const parsed = parseDrawdownJournalLine({ line: JSON.stringify(SAMPLE) });
    expect(unwrap(parsed)).toEqual(SAMPLE);
  });

  it("round-trips an attempt", () => {
    const attempt: DrawdownJournalEvent = {
      attemptedAtIso: "2026-09-10T12:30:00.000Z",
      incidentId: INCIDENT.incidentId,
      kind: "investigation-attempted",
      schemaVersion: 1,
      triggers: [TRIGGER],
    };
    expect(unwrap(parseDrawdownJournalLine({ line: JSON.stringify(attempt) }))).toEqual(attempt);
  });

  it("round-trips an opened investigation", () => {
    const opened: DrawdownJournalEvent = {
      incidentId: INCIDENT.incidentId,
      kind: "investigation-opened",
      recordedAtIso: "2026-09-10T12:31:00.000Z",
      schemaVersion: 1,
      workspaceRef: "workspace:44",
    };
    expect(unwrap(parseDrawdownJournalLine({ line: JSON.stringify(opened) }))).toEqual(opened);
  });

  it("refuses a line that is not JSON", () => {
    expect(claudeErrorLines({ error: unwrapErr(parseDrawdownJournalLine({ line: "{oops" })) })).toEqual([
      "a journal line is not readable JSON",
    ]);
  });

  it("refuses a sample naming a window it does not know", () => {
    const bad = { ...SAMPLE, window: "thirty-day" };
    expect(claudeErrorLines({ error: unwrapErr(parseDrawdownJournalLine({ line: JSON.stringify(bad) })) })).toEqual([
      "a sample line names an unknown window: thirty-day",
    ]);
  });

  it("refuses a sample whose utilization is not a number", () => {
    const bad = { ...SAMPLE, utilization: "lots" };
    expect(claudeErrorLines({ error: unwrapErr(parseDrawdownJournalLine({ line: JSON.stringify(bad) })) })).toEqual([
      "a sample line's utilization is not a finite number",
    ]);
  });

  it("refuses a sample whose reset Date.parse would only guess at", () => {
    const lines = ["0", "2026-10-04T11:00:00", "2026-10-04"].map((resetAtIso) =>
      claudeErrorLines({
        error: unwrapErr(parseDrawdownJournalLine({ line: JSON.stringify({ ...SAMPLE, resetAtIso }) })),
      }),
    );
    expect(lines).toEqual([
      ["a sample line's resetAtIso is not one ISO-8601 instant"],
      ["a sample line's resetAtIso is not one ISO-8601 instant"],
      ["a sample line's resetAtIso is not one ISO-8601 instant"],
    ]);
  });

  it("refuses a sample whose reading is not one instant", () => {
    const bad = { ...SAMPLE, observedAtIso: "yesterday" };
    expect(claudeErrorLines({ error: unwrapErr(parseDrawdownJournalLine({ line: JSON.stringify(bad) })) })).toEqual([
      "a sample line's observedAtIso is not one ISO-8601 instant",
    ]);
  });

  it("keeps a sample whose instants carry an offset", () => {
    const offset = { ...SAMPLE, observedAtIso: "2026-09-10T22:00:00+10:00", resetAtIso: "2026-09-11T04:00:00+10:00" };
    expect(unwrap(parseDrawdownJournalLine({ line: JSON.stringify(offset) }))).toEqual(offset);
  });

  it("refuses a line of an unknown kind rather than swallowing it", () => {
    expect(
      claudeErrorLines({
        error: unwrapErr(parseDrawdownJournalLine({ line: JSON.stringify({ kind: "something-else" }) })),
      }),
    ).toEqual(["a journal line names an unknown kind: something-else"]);
  });
});

describe("samplesOf", () => {
  it("keeps samples and drops investigation events", () => {
    const events: readonly DrawdownJournalEvent[] = [
      SAMPLE,
      {
        incidentId: "x",
        kind: "investigation-failed",
        reason: "no",
        recordedAtIso: "2026-09-10T12:00:00.000Z",
        schemaVersion: 1,
      },
    ];
    expect(samplesOf({ events })).toEqual([SAMPLE]);
  });
});

describe("admitDrawdownInvestigation", () => {
  it("admits an episode nothing has attempted", () => {
    expect(admitDrawdownInvestigation({ history: [], incident: INCIDENT })).toEqual({ kind: "attempt" });
  });

  it("suppresses a second attempt at the same episode", () => {
    const history: readonly DrawdownJournalEvent[] = [
      {
        attemptedAtIso: "2026-09-10T12:30:00.000Z",
        incidentId: INCIDENT.incidentId,
        kind: "investigation-attempted",
        schemaVersion: 1,
        triggers: [TRIGGER],
      },
    ];
    expect(admitDrawdownInvestigation({ history, incident: INCIDENT }).kind).toBe("suppress");
  });

  it("suppresses even when the first attempt FAILED, so a dying process cannot flood workspaces", () => {
    const history: readonly DrawdownJournalEvent[] = [
      {
        attemptedAtIso: "2026-09-10T12:30:00.000Z",
        incidentId: INCIDENT.incidentId,
        kind: "investigation-attempted",
        schemaVersion: 1,
        triggers: [TRIGGER],
      },
      {
        incidentId: INCIDENT.incidentId,
        kind: "investigation-failed",
        reason: "cmux refused",
        recordedAtIso: "2026-09-10T12:31:00.000Z",
        schemaVersion: 1,
      },
    ];
    expect(admitDrawdownInvestigation({ history, incident: INCIDENT }).kind).toBe("suppress");
  });

  it("admits a DIFFERENT episode on the same plan after a reset", () => {
    const history: readonly DrawdownJournalEvent[] = [
      {
        attemptedAtIso: "2026-09-10T12:30:00.000Z",
        incidentId: "plan-a:five-hour:2026-09-10T13:00:00.000Z",
        kind: "investigation-attempted",
        schemaVersion: 1,
        triggers: [TRIGGER],
      },
    ];
    expect(admitDrawdownInvestigation({ history, incident: INCIDENT })).toEqual({ kind: "attempt" });
  });
});

describe("the store, with the retired file imported once", () => {
  const homes: string[] = [];

  function home(): string {
    const dir = mkdtempSync(join(tmpdir(), "drawdown-"));
    homes.push(dir);
    return dir;
  }

  /** Write the retired journal under a home, exactly as the watch used to append it. */
  function writeRetired({ dir, text }: { dir: string; text: string }): void {
    mkdirSync(join(dir, "claude-accounts"), { recursive: true });
    writeFileSync(join(dir, "claude-accounts", "drawdown.jsonl"), text, "utf8");
  }

  afterEach(() => {
    while (homes.length > 0) {
      rmSync(homes.pop()!, { force: true, recursive: true });
    }
  });

  it("reads an empty store with no retired file as empty rather than as a failure", async () => {
    const read = unwrap(await memoryClaudeDrawdownJournalPort().read({ home: home() }));
    expect(read).toEqual({ events: [], unreadable: 0 });
  });

  it("appends and reads back in order", async () => {
    const dir = home();
    const port = memoryClaudeDrawdownJournalPort();
    const second: DrawdownSample = { ...SAMPLE, observedAtIso: "2026-09-10T12:30:00.000Z", utilization: 0.5 };
    expect(unwrap(await port.append({ events: [SAMPLE], home: dir }))).toBe(undefined);
    expect(unwrap(await port.append({ events: [second], home: dir }))).toBe(undefined);
    expect(unwrap(await port.read({ home: dir })).events).toEqual([SAMPLE, second]);
  });

  it("writes nothing at all when handed no events", async () => {
    const dir = home();
    const store = memoryDrawdownStore();
    expect(unwrap(await memoryClaudeDrawdownJournalPort({ store }).append({ events: [], home: dir }))).toBe(undefined);
    expect(store.rows).toEqual([]);
  });

  it("imports the retired file in its line order, keeping a malformed line as unreadable and skipping a blank one", async () => {
    const dir = home();
    const later: DrawdownSample = { ...SAMPLE, observedAtIso: "2026-09-10T12:30:00.000Z" };
    writeRetired({ dir, text: `${JSON.stringify(SAMPLE)}\n\n{not json\n${JSON.stringify(later)}\n` });
    const store = memoryDrawdownStore();
    const read = unwrap(await memoryClaudeDrawdownJournalPort({ store }).read({ home: dir }));
    expect(read).toEqual({ events: [SAMPLE, later], unreadable: 1 });
    expect(store.rows.map((row) => row.importKey.slice(0, 16))).toEqual([
      "import:000000001",
      "import:000000003",
      "import:000000004",
    ]);
  });

  it("keeps two identical lines as two readings, each with its own key", async () => {
    const dir = home();
    writeRetired({ dir, text: `${JSON.stringify(SAMPLE)}\n${JSON.stringify(SAMPLE)}\n` });
    const read = unwrap(await memoryClaudeDrawdownJournalPort().read({ home: dir }));
    expect(read.events).toEqual([SAMPLE, SAMPLE]);
  });

  it("imports once: a later change to the retired file is never read, and a live append follows the import", async () => {
    const dir = home();
    writeRetired({ dir, text: `${JSON.stringify(SAMPLE)}\n` });
    const port = memoryClaudeDrawdownJournalPort();
    const live: DrawdownSample = { ...SAMPLE, observedAtIso: "2026-09-10T13:00:00.000Z" };
    expect(unwrap(await port.append({ events: [live], home: dir }))).toBe(undefined);
    writeRetired({ dir, text: "" });
    expect(unwrap(await port.read({ home: dir })).events).toEqual([SAMPLE, live]);
  });

  it("imports two attempts for one incident and still lets a live claim of that incident in once", async () => {
    const dir = home();
    const attempt = {
      attemptedAtIso: "2026-09-10T12:05:00.000Z",
      incidentId: "plan-a:five-hour:reset",
      kind: "investigation-attempted" as const,
      schemaVersion: 1 as const,
      triggers: [],
    };
    writeRetired({ dir, text: `${JSON.stringify(attempt)}\n${JSON.stringify(attempt)}\n` });
    const port = memoryClaudeDrawdownJournalPort();
    expect(unwrap(await port.read({ home: dir })).events).toEqual([attempt, attempt]);
    expect(unwrap(await port.claimInvestigation({ event: attempt, home: dir }))).toBe("claimed");
    expect(unwrap(await port.claimInvestigation({ event: attempt, home: dir }))).toBe("already-claimed");
  });

  it("refuses a retired line carrying U+0000, raw or escaped, rather than storing changed text", async () => {
    const dir = home();
    writeRetired({ dir, text: `${JSON.stringify(SAMPLE)}\n{\u0000}\n` });
    const store = memoryDrawdownStore();
    const refused = unwrapErr(await memoryClaudeDrawdownJournalPort({ store }).read({ home: dir }));
    expect([refused.code, refused.message]).toEqual([
      "CLAUDE_DRAWDOWN_IMPORT_UNREADABLE",
      expect.stringContaining("line 2 carries U+0000"),
    ]);
    expect([store.marker, store.rows.length]).toEqual([undefined, 0]);
    writeRetired({ dir, text: `${JSON.stringify({ ...SAMPLE, planAlias: "a\u0000b" })}\n` });
    expect(unwrapErr(await memoryClaudeDrawdownJournalPort().read({ home: dir })).message).toContain(
      "line 1 carries U+0000",
    );
  });

  it("refuses an outage rather than reading the retired file", async () => {
    const dir = home();
    writeRetired({ dir, text: `${JSON.stringify(SAMPLE)}\n` });
    const refused = unwrapErr(await unavailableClaudeDrawdownJournalPort().read({ home: dir }));
    expect([refused.code, refused.message]).toEqual([
      "CLAUDE_DRAWDOWN_STORE_UNAVAILABLE",
      expect.stringContaining(DRAWDOWN_FIXTURE_OUTAGE),
    ]);
  });
});
