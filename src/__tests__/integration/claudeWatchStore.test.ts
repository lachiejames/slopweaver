/**
 * `claude watch`'s two store registers against a REAL store: the facts an in-memory store cannot prove — the widened
 * `singleton_register` CHECK admitting `claude-watch-state`, the compare-and-set deciding a real race, the drawdown
 * table's CHECKs and identity order, the one-time import committing marker and rows together, and the unique attempt
 * index settling two concurrent investigation claims.
 *
 * OPT-IN, and never in CI: it needs a real, migrated store, and there is none in any lane. Point it at a THROWAWAY
 * database — never the live fleet's, whose rows ARE this install's registers. This file deletes every row it writes
 * before and after every case:
 *
 *   docker run -d --rm -e POSTGRES_PASSWORD=proof -p 55499:5432 postgres:17
 *   SLOPWEAVER_STORE_URL=postgresql://postgres:proof@127.0.0.1:55499/postgres SLOPWEAVER_ALLOW_UNLANDED_MIGRATION=1 \
 *     slopweaver store push
 *   CLAUDE_WATCH_STORE_PROOF_URL=postgresql://postgres:proof@127.0.0.1:55499/postgres \
 *     yarn vitest run --config config/vitest/integration.ts src/__tests__/integration/claudeWatchStore.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { DrawdownSample } from "../../claude/drawdownAnomaly.js";
import type { DrawdownInvestigationAttempt } from "../../claude/drawdownJournal.js";
import { productionClaudeDrawdownJournalPort } from "../../claude/drawdownJournalStoreRows.js";
import { productionClaudeWatchStatePort } from "../../claude/watchStateStore.js";
import { unwrap, unwrapErr } from "../../lib/result.js";
import { openStore, STORE_URL_ENV, type StoreClient } from "../../store/client.js";
import { claudeDrawdownEventTable } from "../../store/schema/claudeDrawdown.js";
import { homeFileImportTable } from "../../store/schema/homeFileImport.js";
import { singletonRegisterTable } from "../../store/schema/singletonRegister.js";

const PROOF_URL = process.env["CLAUDE_WATCH_STORE_PROOF_URL"];

const SAMPLE: DrawdownSample = {
  kind: "sample",
  observedAtIso: "2026-12-08T12:00:00.000Z",
  planAlias: "plan-a",
  resetAtIso: "2026-12-08T17:00:00.000Z",
  schemaVersion: 1,
  utilization: 0.25,
  window: "five-hour",
};

const ATTEMPT: DrawdownInvestigationAttempt = {
  attemptedAtIso: "2026-12-08T12:05:00.000Z",
  incidentId: "plan-a:five-hour:2026-12-08T17:00:00.000Z",
  kind: "investigation-attempted",
  schemaVersion: 1,
  triggers: [],
};

/** How many lines the timed import carries: the size of the retired journal when this table replaced it. */
const MEASURED_JOURNAL_LINES = 7120;

describe.skipIf(PROOF_URL === undefined)("claude watch's registers in a real store", () => {
  let client: StoreClient;
  let home = "";

  const deleteTheRows = async (): Promise<void> => {
    await client.db.delete(claudeDrawdownEventTable);
    await client.db.delete(homeFileImportTable).where(eq(homeFileImportTable.register, "claude-drawdown"));
    await client.db.delete(singletonRegisterTable).where(eq(singletonRegisterTable.id, "claude-watch-state"));
  };

  /** Write the retired journal under the case's home. */
  const writeJournal = ({ text }: { text: string }): void => {
    mkdirSync(join(home, "claude-accounts"), { recursive: true });
    writeFileSync(join(home, "claude-accounts", "drawdown.jsonl"), text, "utf8");
  };

  beforeAll(() => {
    client = openStore({ url: PROOF_URL! });
  });

  afterAll(async () => {
    await deleteTheRows();
    await client.close();
  });

  beforeEach(async () => {
    // Per case, not once: `setup-ambient-home.ts` clears the selector after EVERY test.
    process.env[STORE_URL_ENV] = PROOF_URL!;
    await deleteTheRows();
    home = mkdtempSync(join(tmpdir(), "claude-watch-store-proof-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("admits the claude-watch-state row, and a stale compare-and-set loses without writing", async () => {
    const port = productionClaudeWatchStatePort();
    const document = { identities: [], rotation: { unavailable: [] } };
    expect(unwrap(await port.compareAndSet({ document, expectedRevision: null, home })).revision).toBe(1);
    const [left, right] = await Promise.all([
      port.compareAndSet({ document, expectedRevision: 1, home }),
      port.compareAndSet({ document, expectedRevision: 1, home }),
    ]);
    expect([left, right].filter((outcome) => outcome.isOk())).toHaveLength(1);
    expect(unwrap(await port.read({ home })).revision).toBe(2);
  });

  it("refuses a sample row naming a window the journal does not know: the CHECK holds", async () => {
    await expect(
      client.db.insert(claudeDrawdownEventTable).values({
        event: { ...SAMPLE, window: "one-day" },
        importKey: "written:bad-window",
        kind: "sample",
        occurredAt: SAMPLE.observedAtIso,
        planAlias: "plan-a",
        window: "one-day",
      }),
    ).rejects.toThrow();
  });

  it("imports the retired journal in line order with its malformed line kept, then appends after it", async () => {
    const later: DrawdownSample = { ...SAMPLE, observedAtIso: "2026-12-08T12:30:00.000Z" };
    writeJournal({ text: `${JSON.stringify(SAMPLE)}\n{not json\n${JSON.stringify(later)}\n` });
    const port = productionClaudeDrawdownJournalPort();
    const live: DrawdownSample = { ...SAMPLE, observedAtIso: "2026-12-08T13:00:00.000Z" };
    expect(unwrap(await port.append({ events: [live], home }))).toBe(undefined);
    writeJournal({ text: "" });
    expect(unwrap(await port.read({ home }))).toEqual({ events: [SAMPLE, later, live], unreadable: 1 });
  });

  it("peeks without importing: no marker and no row", async () => {
    writeJournal({ text: `${JSON.stringify(SAMPLE)}\n` });
    expect(unwrap(await productionClaudeDrawdownJournalPort().peek({ home }))).toEqual({ events: [], unreadable: 0 });
    const markers = await client.db
      .select()
      .from(homeFileImportTable)
      .where(eq(homeFileImportTable.register, "claude-drawdown"));
    expect(markers).toEqual([]);
  });

  it("settles two concurrent claims of one incident with exactly one winner", async () => {
    const port = productionClaudeDrawdownJournalPort();
    unwrap(await port.read({ home }));
    const claims = await Promise.all([
      port.claimInvestigation({ event: ATTEMPT, home }),
      port.claimInvestigation({ event: ATTEMPT, home }),
    ]);
    expect(claims.map((claim) => unwrap(claim)).toSorted()).toEqual(["already-claimed", "claimed"]);
  });

  // The retired journal's admission was a read then an append, so it may hold two attempts for one incident. Both
  // import, the marker's count matches, and a new live claim of that incident is still settled by the live index.
  it("imports two attempts for one incident from the retired file, and the marker still counts every line", async () => {
    writeJournal({ text: `${JSON.stringify(ATTEMPT)}\n${JSON.stringify(ATTEMPT)}\n` });
    const port = productionClaudeDrawdownJournalPort();
    expect(unwrap(await port.read({ home })).events).toEqual([ATTEMPT, ATTEMPT]);
    expect(unwrap(await port.read({ home })).events).toHaveLength(2);
    expect(unwrap(await port.claimInvestigation({ event: ATTEMPT, home }))).toBe("claimed");
  });

  it("refuses a stored row whose event does not decode rather than reading it as empty", async () => {
    const port = productionClaudeDrawdownJournalPort();
    unwrap(await port.read({ home }));
    await client.db.insert(claudeDrawdownEventTable).values({
      event: { kind: "sample" },
      importKey: "written:undecodable",
      kind: "sample",
      occurredAt: "2026-12-08T12:00:00.000Z",
      planAlias: "plan-a",
      window: "five-hour",
    });
    expect(unwrapErr(await port.read({ home })).code).toBe("CLAUDE_DRAWDOWN_STORED_EVENT_INVALID");
  });

  it(`imports a journal of ${String(MEASURED_JOURNAL_LINES)} lines whole, in order, and says how long it took`, async () => {
    const lines = Array.from({ length: MEASURED_JOURNAL_LINES }, (_, index) =>
      JSON.stringify({
        ...SAMPLE,
        observedAtIso: new Date(Date.parse(SAMPLE.observedAtIso) + index * 60_000).toISOString(),
      }),
    );
    writeJournal({ text: `${lines.join("\n")}\n` });
    const started = Date.now();
    const read = unwrap(await productionClaudeDrawdownJournalPort().read({ home }));
    const elapsedMs = Date.now() - started;
    expect(read.events).toHaveLength(MEASURED_JOURNAL_LINES);
    expect(read.events.at(-1)).toEqual(JSON.parse(lines.at(-1)!));
    // Printed, not asserted: the number is the rehearsal's measurement, and a machine's speed is not a contract.
    process.stdout.write(`claude drawdown import: ${String(MEASURED_JOURNAL_LINES)} lines in ${String(elapsedMs)}ms\n`);
    expect(elapsedMs).toBeGreaterThan(0);
  });
});
