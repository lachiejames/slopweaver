/**
 * The placement journal over the `slack-placements` ledger: a row appended is read back in order, the retired file is
 * imported once, a torn line is counted by position beside the readable rows, and an outage is the typed refusal that
 * never reads the retired file.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";
import type { PlacementJournalError } from "../../../../live/slack/placementErrors.js";
import { PlacementJournalErrors } from "../../../../live/slack/placementErrors.js";
import { placementImportFiles } from "../../../../live/slack/placementHomeImport.js";
import {
  PLACEMENT_SCHEMA_VERSION,
  type PlacementJournalPort,
  type PlacementSettled,
  placementJournalPortOver,
} from "../../../../live/slack/placementJournal.js";
import { type InMemoryLedger, inMemoryLedger } from "../../../ledgerFake.js";

const ROW: PlacementSettled = {
  final: { channel: "C0SYN000001", ts: "1790000000.000200" },
  intended: { channel: "C0SYN000001", threadTs: "1790000000.000100" },
  kind: "placement-settled",
  outcome: "verified",
  schemaVersion: PLACEMENT_SCHEMA_VERSION,
  surface: "postAssistantMessage",
  threadRoot: "1790000000.000100",
  tsIso: "2026-12-01T00:00:00.000Z",
};

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A throwaway home, removed after the test. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "placement-journal-"));
  homes.push(home);
  return home;
}

/** The journal's real port over a fresh in-memory `slack-placements` ledger. */
function memoryJournal({ seed = [] }: { seed?: readonly string[] } = {}): {
  readonly journal: PlacementJournalPort;
  readonly ledger: InMemoryLedger<PlacementJournalError>;
} {
  const ledger = inMemoryLedger({
    errors: {
      alreadyAppended: ({ uniqueKey }) => PlacementJournalErrors.rowRefused({ detail: `key ${uniqueKey} is taken` }),
      importUnreadable: PlacementJournalErrors.importUnreadable,
      lineInvalid: PlacementJournalErrors.rowRefused,
      storeUnavailable: PlacementJournalErrors.storeUnavailable,
    },
    importFiles: placementImportFiles,
    now: () => new Date("2026-12-01T00:00:00.000Z"),
    seed: seed.map((line) => ({ line, stream: "" })),
  });
  return { journal: placementJournalPortOver({ ledger }), ledger };
}

describe("the placement journal port", () => {
  it("reads a journal nobody wrote as no rows", async () => {
    const { journal } = memoryJournal();

    expect(unwrap(await journal.read({ home: freshHome() }))).toEqual({ rows: [], unreadable: [] });
  });

  it("round-trips appended rows in order", async () => {
    const { journal } = memoryJournal();
    const home = freshHome();
    const second: PlacementSettled = { ...ROW, outcome: "moved" };
    unwrap(await journal.append({ home, row: ROW }));
    unwrap(await journal.append({ home, row: second }));

    expect(unwrap(await journal.read({ home })).rows).toEqual([ROW, second]);
  });

  it("counts a torn line by position and keeps the rows around it", async () => {
    const { journal } = memoryJournal({ seed: [JSON.stringify(ROW), "{torn", JSON.stringify(ROW)] });

    expect(unwrap(await journal.read({ home: freshHome() }))).toEqual({ rows: [ROW, ROW], unreadable: [2] });
  });

  it("imports the retired file once and ignores a row added to it afterwards", async () => {
    const home = freshHome();
    const path = join(home, "live", "slack", "placements.jsonl");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(ROW)}\n`);
    const { journal } = memoryJournal();

    const first = unwrap(await journal.read({ home }));
    writeFileSync(path, `${JSON.stringify(ROW)}\n${JSON.stringify({ ...ROW, outcome: "held" })}\n`);
    const second = unwrap(await journal.read({ home }));

    expect(first.rows).toEqual([ROW]);
    expect(second.rows).toEqual([ROW]);
  });

  it("refuses an unreachable store for a read and for an append, and never reads the retired file", async () => {
    const home = freshHome();
    const path = join(home, "live", "slack", "placements.jsonl");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(ROW)}\n`);
    const { journal, ledger } = memoryJournal();
    ledger.failNext({ code: "storeUnavailable" });
    const read = await journal.read({ home });
    ledger.failNext({ code: "storeUnavailable" });
    const append = await journal.append({ home, row: ROW });

    expect(unwrapErr(read).code).toBe("PLACEMENT_JOURNAL_STORE_UNAVAILABLE");
    expect(unwrapErr(append).code).toBe("PLACEMENT_JOURNAL_STORE_UNAVAILABLE");
    expect(ledger.store.opened).toBe(0);
  });
});
