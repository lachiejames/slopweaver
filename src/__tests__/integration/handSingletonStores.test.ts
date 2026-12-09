/**
 * The six small hand-step registers against a REAL store: the facts an in-memory store cannot prove — each id passes
 * the known-id CHECK and its empty document round-trips `jsonb`, a real first-import race leaves one winner, a real
 * compare-and-set conflict is returned once and not retried, and an unreachable store is each domain's typed refusal.
 *
 * OPT-IN, and never in CI: it needs a real, migrated local store, and there is none in any lane. Point it at a
 * THROWAWAY database, migrated with `slopweaver store push` as `handRegisterStore.test.ts` says — never `postgres`,
 * which is the live fleet's (`refuseLiveStore` refuses it). This file deletes these six register rows before and
 * after every case:
 *
 *   HAND_STEPS_PROOF_URL=postgresql://postgres:postgres@127.0.0.1:55322/hand_steps_proof \
 *     yarn vitest run --config config/vitest/integration.ts src/__tests__/integration/handSingletonStores.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { laterPressPort } from "../../hand/laterPressStore.js";
import { pushLedgerPort } from "../../hand/push/ledgerStore.js";
import type { SnoozeRecord } from "../../hand/snoozeStore.js";
import { snoozeStoreDomainSeams, snoozeStorePort, snoozeStorePortOver } from "../../hand/snoozeStorePort.js";
import { unwrap, unwrapErr } from "../../lib/result.js";
import { fleetHealthShownPort } from "../../monitor/fleetHealthShownStore.js";
import { escalationHoldStorePort, noteMuteStorePort } from "../../monitor/kindAnswerStore.js";
import { stateHomePaths } from "../../stateHome.js";
import { openStore, STORE_URL_ENV, type StoreClient } from "../../store/client.js";
import { singletonRegisterTable } from "../../store/schema/singletonRegister.js";
import { productionSingletonRegisterSeams, singletonRegister } from "../../store/singletonRegister.js";
import { refuseLiveStore } from "../proofStoreUrl.js";

const PROOF_URL = process.env["HAND_STEPS_PROOF_URL"];

const HAND_IDS = [
  "hand-push-state",
  "hand-snoozes",
  "hand-later-presses",
  "hand-note-mutes",
  "hand-escalation-holds",
  "hand-fleet-health-shown",
] as const;

const UNREACHABLE = "postgresql://postgres:postgres@127.0.0.1:1/nothing";

const SNOOZE: SnoozeRecord = {
  choice: "1h",
  id: "sign-in",
  pressedIso: "2026-12-09T08:00:00.000Z",
  untilIso: "2026-12-09T09:00:00.000Z",
};

describe.skipIf(PROOF_URL === undefined)("the six hand-step registers in a real store", () => {
  let client: StoreClient;
  let home = "";

  const deleteTheRows = async (): Promise<void> => {
    await client.db.delete(singletonRegisterTable).where(inArray(singletonRegisterTable.id, [...HAND_IDS]));
  };

  beforeAll(() => {
    refuseLiveStore({ url: PROOF_URL!, variable: "HAND_STEPS_PROOF_URL" });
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
    home = mkdtempSync(join(tmpdir(), "hand-singleton-proof-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("imports all six absent sources as empty rows at revision 1, which decode back empty", async () => {
    const reads = [
      unwrap(await pushLedgerPort().read({ home })),
      unwrap(await snoozeStorePort().read({ home })),
      [...unwrap(await laterPressPort().read({ home }))],
      unwrap(await noteMuteStorePort().read({ home })),
      unwrap(await escalationHoldStorePort().read({ home })),
      unwrap(await fleetHealthShownPort().read({ home })),
    ];
    const empty = { problems: [], records: [], unreadable: [] };
    expect(reads).toEqual([{ ids: [] }, empty, [], empty, empty, undefined]);
    const rows = await client.db
      .select({
        document: singletonRegisterTable.document,
        id: singletonRegisterTable.id,
        revision: singletonRegisterTable.revision,
      })
      .from(singletonRegisterTable)
      .where(inArray(singletonRegisterTable.id, [...HAND_IDS]))
      .orderBy(singletonRegisterTable.id);
    expect(rows).toEqual([
      { document: { entries: {} }, id: "hand-escalation-holds", revision: 1 },
      { document: { shown: null }, id: "hand-fleet-health-shown", revision: 1 },
      { document: { entries: {} }, id: "hand-later-presses", revision: 1 },
      { document: { entries: {} }, id: "hand-note-mutes", revision: 1 },
      { document: { last: null }, id: "hand-push-state", revision: 1 },
      { document: { entries: {} }, id: "hand-snoozes", revision: 1 },
    ]);
  });

  it("a record appearing after the empty row is never read", async () => {
    unwrap(await snoozeStorePort().read({ home }));
    const dir = stateHomePaths({ home }).handSnoozesDir;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "sign-in.json"), JSON.stringify(SNOOZE));
    expect(unwrap(await snoozeStorePort().stands({ home, id: "sign-in" }))).toBe(false);
  });

  it("two importers racing on a fresh store leave exactly one row, and both read it", async () => {
    const dir = stateHomePaths({ home }).handSnoozesDir;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "sign-in.json"), JSON.stringify(SNOOZE));
    writeFileSync(join(dir, "torn.json"), "{");
    const [left, right] = await Promise.all([snoozeStorePort().read({ home }), snoozeStorePort().read({ home })]);
    expect([unwrap(left).unreadable, unwrap(right).unreadable]).toEqual([["torn"], ["torn"]]);
    const rows = await client.db
      .select({ revision: singletonRegisterTable.revision })
      .from(singletonRegisterTable)
      .where(eq(singletonRegisterTable.id, "hand-snoozes"));
    expect(rows).toEqual([{ revision: 1 }]);
  });

  it("a compare-and-set conflict is returned once, never retried", async () => {
    unwrap(await snoozeStorePort().read({ home }));
    const real = singletonRegister({
      seams: productionSingletonRegisterSeams({ ...snoozeStoreDomainSeams(), id: "hand-snoozes" }),
    });
    let attempts = 0;
    // Another writer lands between this writer's read and its compare-and-set, through the real statement.
    const racing: typeof real = {
      ...real,
      compareAndSet: async (request) => {
        attempts += 1;
        await client.db
          .update(singletonRegisterTable)
          .set({ revision: sql`${singletonRegisterTable.revision} + 1` })
          .where(eq(singletonRegisterTable.id, "hand-snoozes"));
        return real.compareAndSet(request);
      },
    };
    const written = await snoozeStorePortOver({ register: racing }).record({ home, record: SNOOZE });
    const rows = await client.db
      .select({ revision: singletonRegisterTable.revision })
      .from(singletonRegisterTable)
      .where(eq(singletonRegisterTable.id, "hand-snoozes"));
    expect([unwrapErr(written).code, attempts, rows]).toEqual(["HAND_STATE_REVISION_CONFLICT", 1, [{ revision: 2 }]]);
  });

  it("an unreachable store is each domain's typed refusal, never an empty register", async () => {
    process.env[STORE_URL_ENV] = UNREACHABLE;
    const codes = [
      unwrapErr(await pushLedgerPort().read({ home })).code,
      unwrapErr(await snoozeStorePort().stands({ home, id: "sign-in" })).code,
      unwrapErr(await laterPressPort().stands({ home, id: "sign-in" })).code,
      unwrapErr(await noteMuteStorePort().stands({ home, key: "fleet-unhealthy" })).code,
      unwrapErr(await escalationHoldStorePort().stands({ home, key: "mon-fleet-acme" })).code,
      unwrapErr(await fleetHealthShownPort().read({ home })).code,
    ];
    expect(codes).toEqual([
      "HAND_STATE_STORE_UNAVAILABLE",
      "HAND_STATE_STORE_UNAVAILABLE",
      "HAND_STATE_STORE_UNAVAILABLE",
      "MONITOR_REGISTER_UNAVAILABLE",
      "MONITOR_REGISTER_UNAVAILABLE",
      "MONITOR_REGISTER_UNAVAILABLE",
    ]);
  });
});
