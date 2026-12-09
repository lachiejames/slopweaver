/**
 * The drawdown pass's journal, reached through the dependencies `claude watch` injects over a port: an event appended
 * reads back, a dry run's read imports nothing, a second claim of one incident loses, and a store that cannot be
 * opened reports one line saying so. The investigation spawn is not exercised here — it opens a visible cmux
 * workspace.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DrawdownSample } from "../../../../../claude/drawdownAnomaly.js";
import type { DrawdownInvestigationAttempt } from "../../../../../claude/drawdownJournal.js";
import { drawdownTickDeps } from "../../../../../cli/commands/claude/drawdownDeps.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import {
  DRAWDOWN_FIXTURE_OUTAGE,
  memoryClaudeDrawdownJournalPort,
  memoryDrawdownStore,
  unavailableClaudeDrawdownJournalPort,
} from "../../../../claudeDrawdownJournalFixture.js";

const SAMPLE: DrawdownSample = {
  kind: "sample",
  observedAtIso: "2026-09-10T12:00:00.000Z",
  planAlias: "plan-a",
  resetAtIso: "2026-09-10T18:00:00.000Z",
  schemaVersion: 1,
  utilization: 0.25,
  window: "five-hour",
};

const ATTEMPT: DrawdownInvestigationAttempt = {
  attemptedAtIso: "2026-09-10T12:05:00.000Z",
  incidentId: "plan-a:five-hour:2026-09-10T18:00:00.000Z",
  kind: "investigation-attempted",
  schemaVersion: 1,
  triggers: [],
};

const homes: string[] = [];

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "drawdown-deps-"));
  homes.push(home);
  return home;
}

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

describe("drawdownTickDeps", () => {
  it("reads back an event it appended", async () => {
    const home = freshHome();
    const deps = drawdownTickDeps({ port: memoryClaudeDrawdownJournalPort() });
    expect(unwrap(await deps.appendJournal({ events: [SAMPLE], home }))).toBe(undefined);
    expect(unwrap(await deps.readJournal({ home, importRetired: true }))).toEqual({ events: [SAMPLE], unreadable: 0 });
  });

  it("reads an empty store with no retired file as empty", async () => {
    const deps = drawdownTickDeps({ port: memoryClaudeDrawdownJournalPort() });
    expect(unwrap(await deps.readJournal({ home: freshHome(), importRetired: true }))).toEqual({
      events: [],
      unreadable: 0,
    });
  });

  it("imports nothing on a dry run's read, even with a retired file waiting", async () => {
    const home = freshHome();
    mkdirSync(join(home, "claude-accounts"), { recursive: true });
    writeFileSync(join(home, "claude-accounts", "drawdown.jsonl"), `${JSON.stringify(SAMPLE)}\n`);
    const store = memoryDrawdownStore();
    const deps = drawdownTickDeps({ port: memoryClaudeDrawdownJournalPort({ store }) });
    expect(unwrap(await deps.readJournal({ home, importRetired: false }))).toEqual({ events: [], unreadable: 0 });
    expect([store.marker, store.rows.length]).toEqual([undefined, 0]);
  });

  it("claims an incident once, and a second claim of the same incident loses", async () => {
    const home = freshHome();
    const deps = drawdownTickDeps({ port: memoryClaudeDrawdownJournalPort() });
    expect(unwrap(await deps.claimInvestigation({ event: ATTEMPT, home }))).toBe("claimed");
    expect(unwrap(await deps.claimInvestigation({ event: ATTEMPT, home }))).toBe("already-claimed");
  });

  it("reports one line when the store cannot be opened", async () => {
    const deps = drawdownTickDeps({ port: unavailableClaudeDrawdownJournalPort() });
    const lines = unwrapErr(await deps.readJournal({ home: freshHome(), importRetired: true }));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(DRAWDOWN_FIXTURE_OUTAGE);
  });
});
