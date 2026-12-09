/**
 * The per-key register against a REAL store: what the in-memory fake (`../keyedRegisterFake.ts`) cannot prove — the
 * known-register CHECK, the `jsonb` round trip, the one-time import's marker under two racing first readers, the
 * compare-and-set predicate deciding a real race, the partial unique index refusing a second open propagation batch,
 * the worker-session lookup through its index, byte-ordered paging under the database's own collation, and an
 * unreachable store refusing without ever reading the old directory.
 *
 * OPT-IN, and never in CI: it needs a real, migrated store, and there is none in the integration lane. Point it at a
 * THROWAWAY database — never `postgres`, which is the live fleet's. This file deletes every row of the registers it
 * uses, and their import markers, before and after every case:
 *
 *   createdb -h 127.0.0.1 -p 55322 -U postgres keyed_register_proof
 *   SLOPWEAVER_ALLOW_UNLANDED_MIGRATION=1 \
 *     SLOPWEAVER_STORE_URL=postgresql://postgres:postgres@127.0.0.1:55322/keyed_register_proof slopweaver store push
 *   KEYED_REGISTER_PROOF_URL=postgresql://postgres:postgres@127.0.0.1:55322/keyed_register_proof \
 *     yarn vitest run --config config/vitest/integration.ts src/__tests__/integration/keyedRegisterStore.test.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../lib/result.js";
import { openStore, STORE_URL_ENV, type StoreClient } from "../../store/client.js";
import { keyedRegister, productionKeyedRegisterSeams } from "../../store/keyedRegister.js";
import { keyedRegisterRowsOver } from "../../store/keyedRegisterRows.js";
import { homeFileImportTable } from "../../store/schema/homeFileImport.js";
import { type KeyedRegisterId, keyedRegisterTable } from "../../store/schema/keyedRegister.js";
import {
  decodeProbe,
  type Probe,
  type ProbeError,
  ProbeErrors,
  readProbeDirectory,
  writeProbeFile,
} from "../keyedRegisterProbe.js";
import { refuseLiveStore } from "../proofStoreUrl.js";

const PROOF_URL = process.env["KEYED_REGISTER_PROOF_URL"];

/** The registers this file writes, so it clears exactly those. */
const USED: readonly KeyedRegisterId[] = [
  "recipe-finding-debts",
  "recipe-propagation-batches",
  "slack-worker-sessions",
];

/**
 * A probe register over the real store.
 *
 * @param register which register's rows
 * @returns its operations
 */
function probeOver({ register }: { register: KeyedRegisterId }) {
  return keyedRegister<Probe, ProbeError>({
    seams: productionKeyedRegisterSeams({
      decodeStored: decodeProbe,
      errors: ProbeErrors,
      readImport: readProbeDirectory,
      register,
    }),
  });
}

describe.skipIf(PROOF_URL === undefined)("the per-key register in a real store", () => {
  let client: StoreClient;
  let home = "";

  const clearTheRegisters = async (): Promise<void> => {
    await client.db.delete(keyedRegisterTable).where(inArray(keyedRegisterTable.register, [...USED]));
    await client.db.delete(homeFileImportTable).where(inArray(homeFileImportTable.register, [...USED]));
  };

  beforeAll(() => {
    refuseLiveStore({ url: PROOF_URL!, variable: "KEYED_REGISTER_PROOF_URL" });
    client = openStore({ url: PROOF_URL! });
  });

  afterAll(async () => {
    await clearTheRegisters();
    await client.close();
  });

  beforeEach(async () => {
    // Per case, not once: `setup-ambient-home.ts` clears the selector after EVERY test.
    process.env[STORE_URL_ENV] = PROOF_URL!;
    await clearTheRegisters();
    home = mkdtempSync(join(tmpdir(), "keyed-register-proof-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("refuses a row of an undeclared register: the set is closed by CHECK", async () => {
    await expect(
      client.db
        .insert(keyedRegisterTable)
        .values({ document: {}, key: "k", register: "another" as KeyedRegisterId, revision: 1 }),
    ).rejects.toThrow();
  });

  it("imports the old directory once under two racing first readers; a later change is ignored", async () => {
    writeProbeFile({ home, name: "a.json", text: JSON.stringify({ name: "first" }) });
    writeProbeFile({ home, name: "b.json", text: JSON.stringify({ nameless: true }) });
    const register = probeOver({ register: "recipe-finding-debts" });
    const [left, right] = await Promise.all([register.get({ home, key: "a" }), register.get({ home, key: "a" })]);
    writeProbeFile({ home, name: "a.json", text: JSON.stringify({ name: "second" }) });
    const again = unwrap(await register.get({ home, key: "a" }));
    const markers = await client.db
      .select()
      .from(homeFileImportTable)
      .where(inArray(homeFileImportTable.register, [...USED]));
    expect([unwrap(left)!.document.name, unwrap(right)!.document.name, again!.document.name]).toEqual([
      "first",
      "first",
      "first",
    ]);
    expect(markers.map((marker) => [marker.register, marker.sourceState, marker.records])).toEqual([
      ["recipe-finding-debts", "present", 2],
    ]);
    expect(
      unwrapErr(unwrap(await register.list({ afterKey: "a", home, keyPrefix: undefined, limit: 5 }))[0]!.decoded).code,
    ).toBe("PROBE_INVALID");
  });

  it("trusts a register's marker on presence alone once every imported row is deleted", async () => {
    writeProbeFile({ home, name: "a.json", text: JSON.stringify({ name: "claim" }) });
    const register = probeOver({ register: "recipe-finding-debts" });
    unwrap(await register.compareAndDelete({ expectedRevision: 1, home, key: "a" }));
    // The rows' own marker read, over this file's client: never closed here, the file owns it.
    const marker = unwrap(await keyedRegisterRowsOver({ client, register: "recipe-finding-debts" }).marker());
    const listed = unwrap(await register.list({ afterKey: undefined, home, keyPrefix: undefined, limit: 5 }));
    expect([marker, listed]).toEqual([{ records: 1, rowsDeletable: true, tableHasRows: false }, []]);
  });

  it("decides a real compare-and-set race: one writer at revision 1 wins, the other is refused once", async () => {
    const register = probeOver({ register: "recipe-finding-debts" });
    unwrap(await register.insertIfAbsent({ document: { name: "seed" }, home, key: "k" }));
    const outcomes = await Promise.all(
      ["left", "right"].map((name) =>
        register.compareAndSet({ document: { name }, expectedRevision: 1, home, key: "k" }),
      ),
    );
    const codes = outcomes.map((result) => (result.isOk() ? "won" : result.error.code)).toSorted();
    expect(codes).toEqual(["PROBE_REVISION_CONFLICT", "won"]);
    expect(unwrap(await register.get({ home, key: "k" }))!.revision).toBe(2);
  });

  it("moves a row in one transaction: two racing movers, one wins; every target taken rolls the delete back", async () => {
    const register = probeOver({ register: "recipe-finding-debts" });
    unwrap(await register.insertIfAbsent({ document: { name: "late" }, home, key: "current" }));
    unwrap(await register.insertIfAbsent({ document: { name: "older" }, home, key: "archive-1" }));
    const outcomes = await Promise.all(
      ["left", "right"].map(() =>
        register.compareAndMove({ expectedRevision: 1, fromKey: "current", home, toKeys: ["archive-1", "archive-2"] }),
      ),
    );
    const codes = outcomes.map((result) => (result.isOk() ? result.value : result.error.code)).toSorted();
    expect(codes).toEqual(["PROBE_REVISION_CONFLICT", "archive-2"]);
    expect(unwrap(await register.get({ home, key: "archive-2" }))!.document.name).toBe("late");

    unwrap(await register.insertIfAbsent({ document: { name: "again" }, home, key: "current" }));
    const taken = unwrapErr(
      await register.compareAndMove({
        expectedRevision: 1,
        fromKey: "current",
        home,
        toKeys: ["archive-1", "archive-2"],
      }),
    );
    expect(taken.code).toBe("PROBE_ALREADY_EXISTS");
    expect(unwrap(await register.get({ home, key: "current" }))!.document.name).toBe("again");
  });

  it("refuses a second create of one key, and deletes only at the revision it names", async () => {
    const register = probeOver({ register: "recipe-finding-debts" });
    unwrap(await register.insertIfAbsent({ document: { name: "one" }, home, key: "k" }));
    const again = unwrapErr(await register.insertIfAbsent({ document: { name: "two" }, home, key: "k" }));
    const stale = unwrapErr(await register.compareAndDelete({ expectedRevision: 2, home, key: "k" }));
    unwrap(await register.compareAndDelete({ expectedRevision: 1, home, key: "k" }));
    expect([again.code, stale.code, unwrap(await register.get({ home, key: "k" }))]).toEqual([
      "PROBE_ALREADY_EXISTS",
      "PROBE_REVISION_CONFLICT",
      undefined,
    ]);
  });

  it("holds at most one open propagation batch: a second is refused, and retiring the first frees the slot", async () => {
    const batches = probeOver({ register: "recipe-propagation-batches" });
    unwrap(await batches.insertIfAbsent({ document: { name: "b1", retiredAtIso: null }, home, key: "b1" }));
    const second = unwrapErr(
      await batches.insertIfAbsent({ document: { name: "b2", retiredAtIso: null }, home, key: "b2" }),
    );
    unwrap(
      await batches.compareAndSet({
        document: { name: "b1", retiredAtIso: "2026-12-09T08:00:00.000Z" },
        expectedRevision: 1,
        home,
        key: "b1",
      }),
    );
    unwrap(await batches.insertIfAbsent({ document: { name: "b2", retiredAtIso: null }, home, key: "b2" }));
    const open = unwrap(await batches.findByDocumentField({ field: "retiredAtIso", home, value: null }));
    expect([second.code, open.map((row) => row.key)]).toEqual(["PROBE_ALREADY_EXISTS", ["b2"]]);
  });

  it("finds a worker session by its id", async () => {
    const sessions = probeOver({ register: "slack-worker-sessions" });
    unwrap(await sessions.insertIfAbsent({ document: { name: "w1", sessionId: "s-1" }, home, key: "C1-1.000" }));
    unwrap(await sessions.insertIfAbsent({ document: { name: "w2", sessionId: "s-2" }, home, key: "C1-2.000" }));
    const found = unwrap(await sessions.findByDocumentField({ field: "sessionId", home, value: "s-2" }));
    expect(found.map((row) => [row.key, row.document.name])).toEqual([["C1-2.000", "w2"]]);
  });

  it("pages in byte order whatever the database's locale, as the fake does", async () => {
    const register = probeOver({ register: "recipe-finding-debts" });
    for (const key of ["ask-b", "Zed", "ask_a", "ask-a", "Ask"]) {
      unwrap(await register.insertIfAbsent({ document: { name: key }, home, key }));
    }
    const first = unwrap(await register.list({ afterKey: undefined, home, keyPrefix: undefined, limit: 3 }));
    const rest = unwrap(await register.list({ afterKey: first.at(-1)!.key, home, keyPrefix: "ask", limit: 5 }));
    expect([first.map((entry) => entry.key), rest.map((entry) => entry.key)]).toEqual([
      ["Ask", "Zed", "ask-a"],
      ["ask-b", "ask_a"],
    ]);
  });

  it("refuses on an unreachable store, never reading the old directory", async () => {
    writeProbeFile({ home, name: "a.json", text: JSON.stringify({ name: "on disk" }) });
    process.env[STORE_URL_ENV] = "postgresql://postgres:postgres@127.0.0.1:1/nothing";
    const refused = unwrapErr(await probeOver({ register: "recipe-finding-debts" }).get({ home, key: "a" }));
    process.env[STORE_URL_ENV] = PROOF_URL!;
    const markers = await client.db
      .select()
      .from(homeFileImportTable)
      .where(inArray(homeFileImportTable.register, [...USED]));
    expect([refused.code, markers.length]).toEqual(["PROBE_STORE_UNAVAILABLE", 0]);
  });
});
