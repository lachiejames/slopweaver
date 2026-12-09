/*
 * The push lane's memory over the REAL register orchestration and an in-memory row: an absent ledger imports an empty
 * row at revision 1, a ledger appearing after that is never read, the last valid row of a present one imports once,
 * a malformed line refuses the import, a change is one read and one compare-and-set returned on conflict without a
 * retry, and an outage is a typed refusal — never the empty set that would re-push everything.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { pushLedgerDomainSeams, pushLedgerPortOver } from "../../../hand/push/ledgerStore.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { stateHomePaths } from "../../../stateHome.js";
import { singletonRegister } from "../../../store/singletonRegister.js";
import { memoryPushLedgerPort, unavailableHandSingletonPorts } from "../../handSingletonStoresFixture.js";
import {
  FIXTURE_OUTAGE_REASON,
  memorySingletonStore,
  racingSingletonRegisterSeams,
} from "../../singletonRegisterFixture.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sw-pushstore-"));
  homes.push(home);
  return home;
}

function retire({ home, lines }: { home: string; lines: readonly string[] }): void {
  const path = stateHomePaths({ home }).handPushedJsonl;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((line) => `${line}\n`).join(""));
}

const FIRST = JSON.stringify({ atIso: "2026-12-09T08:00:00.000Z", outstanding: ["hand:a"], sent: true });
const SECOND = JSON.stringify({ atIso: "2026-12-09T08:05:00.000Z", outstanding: ["hand:a", "hand:b"], sent: true });

describe("the push ledger's store port", () => {
  it("imports an absent ledger as an empty row at revision 1, the empty set", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const read = unwrap(await memoryPushLedgerPort({ store }).read({ home }));
    expect([read.ids, store.rows.get(home)]).toEqual([[], { document: { last: null }, revision: 1 }]);
  });

  it("never reads a ledger that appears after the empty row", async () => {
    const home = freshHome();
    const port = memoryPushLedgerPort();
    unwrap(await port.read({ home }));
    retire({ home, lines: [FIRST] });
    expect(unwrap(await port.read({ home })).ids).toEqual([]);
  });

  it("imports the last valid row of a present ledger once", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    retire({ home, lines: [FIRST, "", SECOND] });
    const read = unwrap(await memoryPushLedgerPort({ store }).read({ home }));
    expect([read.ids, store.rows.get(home)!.revision]).toEqual([["hand:a", "hand:b"], 1]);
  });

  it("refuses the import on a malformed earlier line, creating no row", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    retire({ home, lines: ["{", SECOND] });
    const read = await memoryPushLedgerPort({ store }).read({ home });
    expect([unwrapErr(read).code, store.rows.has(home)]).toEqual(["CORRUPT_ROW", false]);
  });

  it("records a pass as the last, which the next read judges by", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryPushLedgerPort({ store });
    unwrap(
      await port.record({ home, row: { atIso: "2026-12-09T09:00:00.000Z", outstanding: ["hand:c"], sent: true } }),
    );
    expect([unwrap(await port.read({ home })).ids, store.rows.get(home)!.revision]).toEqual([["hand:c"], 2]);
  });

  it("departs a subject the last pass carried, as a bookkeeping row", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    retire({ home, lines: [SECOND] });
    const port = memoryPushLedgerPort({ store });
    const departed = unwrap(await port.depart({ atIso: "2026-12-09T09:00:00.000Z", home, subjectId: "hand:a" }));
    expect([departed, store.rows.get(home)!.document]).toEqual([
      true,
      { last: { atIso: "2026-12-09T09:00:00.000Z", outstanding: ["hand:b"], sent: false } },
    ]);
  });

  it("writes nothing for a subject the last pass did not carry", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    retire({ home, lines: [FIRST] });
    const port = memoryPushLedgerPort({ store });
    const departed = unwrap(await port.depart({ atIso: "2026-12-09T09:00:00.000Z", home, subjectId: "hand:z" }));
    expect([departed, store.rows.get(home)!.revision, store.opened]).toEqual([false, 1, 1]);
  });

  it("returns a conflict after one read and one compare-and-set, never retrying", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { last: null }, revision: 1 });
    const interloper = { last: { atIso: "2026-12-09T08:30:00.000Z", outstanding: ["hand:x"], sent: true } };
    const port = pushLedgerPortOver({
      register: singletonRegister({
        seams: racingSingletonRegisterSeams({ ...pushLedgerDomainSeams(), interloper, store }),
      }),
    });
    const written = await port.record({
      home,
      row: { atIso: "2026-12-09T09:00:00.000Z", outstanding: ["hand:c"], sent: true },
    });
    expect([unwrapErr(written).code, store.opened, store.rows.get(home)]).toEqual([
      "HAND_STATE_REVISION_CONFLICT",
      2,
      { document: interloper, revision: 2 },
    ]);
  });

  it("refuses a stored row that is not a ledger document", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { last: { outstanding: "hand:a" } }, revision: 3 });
    expect(unwrapErr(await memoryPushLedgerPort({ store }).read({ home })).code).toBe("HAND_STATE_INVALID");
  });

  it("refuses a read and a write during an outage, never the retired ledger", async () => {
    const home = freshHome();
    retire({ home, lines: [FIRST] });
    const port = unavailableHandSingletonPorts().pushLedger;
    const read = unwrapErr(await port.read({ home }));
    const written = unwrapErr(
      await port.record({ home, row: { atIso: "2026-12-09T09:00:00.000Z", outstanding: [], sent: false } }),
    );
    expect([read.code, written.code]).toEqual(["HAND_STATE_STORE_UNAVAILABLE", "HAND_STATE_STORE_UNAVAILABLE"]);
    expect(read.message).toContain(FIXTURE_OUTAGE_REASON);
  });
});
