/**
 * The hold journal's store port over an in-memory ledger (`../../../mergeHoldFake.ts`) — the REAL port, ledger
 * orchestration and retired-file import, the database alone swapped. A throwaway `mkdtempSync` home carries the
 * retired `hold-ledger.jsonl` where a case needs one, so the one-time import reads a real file.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  type HoldLedgerKind,
  type HoldLedgerRow,
  holdLedgerLine,
  holdLedgerRow,
} from "../../../../outbound/github/holdLedger.js";
import { DEFAULT_HOLD_STALE_MINUTES, type MergeHold } from "../../../../outbound/github/mergeHold.js";
import { MergeHoldStoreErrors } from "../../../../outbound/github/mergeHoldErrors.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../ledgerFake.js";
import { inMemoryHoldLedger } from "../../../mergeHoldFake.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "slop-hold-ledger-"));
});
afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** One standing hold; a case overrides only the field it is about. */
function hold(over: Partial<MergeHold> = {}): MergeHold {
  return {
    atIso: "2026-08-28T01:00:00.000Z",
    holder: "a-session",
    pr: 32,
    repo: "owner/name",
    staleMinutes: DEFAULT_HOLD_STALE_MINUTES,
    staleWarnedAtIso: undefined,
    why: "rebase hell",
    ...over,
  };
}

/** One row about the shared fixture hold, at a given instant. */
function row({ kind, nowIso, pr }: { kind: HoldLedgerKind; nowIso: string; pr?: number }): HoldLedgerRow {
  return holdLedgerRow({ hold: hold(pr === undefined ? {} : { pr }), kind, nowIso });
}

/** Write the retired journal under the throwaway home, as a build before the move left it. */
function writeRetired({ lines }: { lines: readonly string[] }): void {
  const path = stateHomePaths({ home }).live.github.holdLedgerJsonl;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`);
}

describe("the hold journal port", () => {
  it("reports an empty journal for a home that has never held anything", async () => {
    expect(unwrap(await inMemoryHoldLedger().port.recent({ home, limit: 20 }))).toEqual([]);
  });

  it("reads back exactly what was appended, oldest first", async () => {
    const { port } = inMemoryHoldLedger();
    const held = row({ kind: "held", nowIso: "2026-08-28T01:00:00.000Z" });
    const released = row({ kind: "released", nowIso: "2026-08-28T02:00:00.000Z" });

    unwrap(await port.append({ home, row: held }));
    unwrap(await port.append({ home, row: released }));

    expect(unwrap(await port.recent({ home, limit: 20 }))).toEqual([held, released]);
  });

  it("keeps the NEWEST rows when the journal is longer than the bound", async () => {
    const { port } = inMemoryHoldLedger();
    for (const pr of [1, 2, 3]) {
      unwrap(await port.append({ home, row: row({ kind: "held", nowIso: "2026-08-28T01:00:00.000Z", pr }) }));
    }

    expect(unwrap(await port.recent({ home, limit: 2 })).map((entry) => entry.pr)).toEqual([2, 3]);
  });

  it("reads nothing at all for a non-positive bound, opening no connection", async () => {
    const { port, ledger } = inMemoryHoldLedger();

    expect(unwrap(await port.recent({ home, limit: 0 }))).toEqual([]);
    expect(ledger.store.opened).toBe(0);
  });

  it("imports the retired hold-ledger.jsonl once, line for line, and a later change to it is ignored", async () => {
    const held = row({ kind: "held", nowIso: "2026-08-28T01:00:00.000Z" });
    writeRetired({ lines: [holdLedgerLine({ row: held })] });
    const { port, ledger } = inMemoryHoldLedger();

    expect(unwrap(await port.recent({ home, limit: 20 }))).toEqual([held]);
    writeRetired({
      lines: [holdLedgerLine({ row: held }), holdLedgerLine({ row: row({ kind: "stale", nowIso: "x" }) })],
    });

    expect(unwrap(await port.recent({ home, limit: 20 }))).toEqual([held]);
    expect(ledger.store.marker).toEqual({ records: 1 });
  });

  it("imports a torn line verbatim and the reader skips it, keeping the rest", async () => {
    const held = row({ kind: "held", nowIso: "2026-08-28T01:00:00.000Z" });
    const released = row({ kind: "released", nowIso: "2026-08-28T02:00:00.000Z" });
    writeRetired({
      lines: [holdLedgerLine({ row: held }), '{"kind":"held","repo":', holdLedgerLine({ row: released })],
    });

    const read = unwrap(await inMemoryHoldLedger().port.recent({ home, limit: 20 }));

    expect(read.map((entry) => entry.kind)).toEqual(["held", "released"]);
  });

  it("refuses on an outage and never reads the retired file, though a different one is in place", async () => {
    writeRetired({ lines: [holdLedgerLine({ row: row({ kind: "held", nowIso: "2026-08-28T01:00:00.000Z" }) })] });
    const { port, ledger } = inMemoryHoldLedger();
    ledger.failNext({ code: "storeUnavailable" });

    expect(unwrapErr(await port.recent({ home, limit: 20 }))).toEqual(
      MergeHoldStoreErrors.holdLedgerStoreUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON }),
    );
    expect(ledger.store.marker).toBe(undefined);
    expect(ledger.store.lines).toEqual([]);
  });

  it("refuses an append on an outage, writing nothing", async () => {
    const { port, ledger } = inMemoryHoldLedger();
    ledger.failNext({ code: "storeUnavailable" });

    expect(
      unwrapErr(await port.append({ home, row: row({ kind: "held", nowIso: "2026-08-28T01:00:00.000Z" }) })),
    ).toEqual(
      MergeHoldStoreErrors.holdLedgerStoreUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON }),
    );
    expect(ledger.store.lines).toEqual([]);
  });
});
