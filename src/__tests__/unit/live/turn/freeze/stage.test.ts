/**
 * `turn freeze`'s export half: one ask's store rows staged back out in the retired `live/slack/` layout — the fixture
 * format, unchanged — over the in-memory fakes. And the detective-wave port the staging reads, held to the import-once,
 * outage and create-once contract every turn record port carries.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { stageTurnRecords } from "../../../../../live/turn/freeze/stage.js";
import { TurnRecordErrors } from "../../../../../live/turn/turnRecordErrors.js";
import { KEYED_FAKE_OUTAGE_REASON } from "../../../../keyedRegisterFake.js";
import { inMemoryTurnStores } from "../../../../turnStoresFake.js";
import { RECORD } from "../review/harness.js";

const NOW = new Date("2026-09-17T01:02:03.000Z");
const ASK = { channel: RECORD.channel, messageTs: RECORD.messageTs };
const KEY = `${ASK.channel}-${ASK.messageTs}`;
const IDENTITY = { ...ASK, threadTs: RECORD.threadTs };

describe("stageTurnRecords and the detective-wave port", () => {
  const roots: string[] = [];
  const fresh = ({ prefix }: { prefix: string }): string => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return root;
  };
  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("writes the ask's rows back out in the retired layout, verdict bytes and draft bytes verbatim", async () => {
    const home = fresh({ prefix: "sw-stage-home-" });
    const into = fresh({ prefix: "sw-stage-into-" });
    const { stores } = inMemoryTurnStores({ now: () => NOW });
    const records = stores.turnRecords;
    unwrap(await records.reviews.writeRecord({ home, record: RECORD }));
    unwrap(await records.reviews.insertVerdict({ askKey: KEY, fileName: "verdict.json", home, text: "{ raw }" }));
    unwrap(
      await records.checkpoints.writeDraft({
        home,
        identity: IDENTITY,
        row: {
          answerDigest: "sha256:aa",
          dispatchId: "d1",
          draftFile: "draft-sha256-aa.json",
          leaseExpiresAt: "2026-09-17T02:00:00.000Z",
          recordedAtIso: "2026-09-17T01:00:00.000Z",
        },
        text: '{ "answer" :1 }',
      }),
    );
    unwrap(await records.detectiveWaves.record({ home, identity: ASK, wave: { detectives: 2 }, waveName: "store-1" }));
    const skipped: string[] = [];
    unwrap(await stageTurnRecords({ askIdentity: ASK, home, into, skipped, turnRecords: records }));
    const slack = join(into, "live", "slack");
    expect(JSON.parse(readFileSync(join(slack, "reviews", KEY, "record.json"), "utf8"))).toEqual(RECORD);
    expect(readFileSync(join(slack, "reviews", KEY, "verdict.json"), "utf8")).toBe("{ raw }");
    expect(readFileSync(join(slack, "checkpoints", KEY, "draft-sha256-aa.json"), "utf8")).toBe('{ "answer" :1 }');
    expect(JSON.parse(readFileSync(join(slack, "checkpoints", KEY, "log.jsonl"), "utf8"))).toEqual({
      answerDigest: "sha256:aa",
      dispatchId: "d1",
      draftFile: "draft-sha256-aa.json",
      leaseExpiresAt: "2026-09-17T02:00:00.000Z",
      recordedAtIso: "2026-09-17T01:00:00.000Z",
      schemaVersion: 1,
    });
    expect(JSON.parse(readFileSync(join(slack, "detectives", KEY, "store-1", "wave.json"), "utf8"))).toEqual({
      detectives: 2,
    });
    expect([existsSync(join(slack, "dispatches")), existsSync(join(slack, "turn-markers")), skipped]).toEqual([
      false,
      false,
      [],
    ]);
  });

  it("names a record that will not decode rather than staging it", async () => {
    const home = fresh({ prefix: "sw-stage-home-" });
    const into = fresh({ prefix: "sw-stage-into-" });
    mkdirSync(join(home, "live", "slack", "dispatches"), { recursive: true });
    writeFileSync(join(home, "live", "slack", "dispatches", `${KEY}.json`), '{"schemaVersion":1}');
    const { stores } = inMemoryTurnStores({ now: () => NOW });
    const skipped: string[] = [];
    unwrap(await stageTurnRecords({ askIdentity: ASK, home, into, skipped, turnRecords: stores.turnRecords }));
    expect(skipped).toEqual([
      `${TurnRecordErrors.staleVersion({ key: KEY, register: "slack-dispatches", version: 1 }).message} — not frozen`,
    ]);
    expect(existsSync(join(into, "live", "slack", "dispatches", `${KEY}.json`))).toBe(false);
  });

  it("refuses the whole staging on a store outage, never falling back to the retired files", async () => {
    const home = fresh({ prefix: "sw-stage-home-" });
    const into = fresh({ prefix: "sw-stage-into-" });
    mkdirSync(join(home, "live", "slack", "dispatches"), { recursive: true });
    writeFileSync(join(home, "live", "slack", "dispatches", `${KEY}.json`), "{}");
    const { stores, fakes } = inMemoryTurnStores({ now: () => NOW });
    fakes.dispatches.failNext({ code: "storeUnavailable" });
    const staged = await stageTurnRecords({
      askIdentity: ASK,
      home,
      into,
      skipped: [],
      turnRecords: stores.turnRecords,
    });
    expect(unwrapErr(staged)).toEqual(
      TurnRecordErrors.storeUnavailable({
        doing: "be opened",
        reason: KEYED_FAKE_OUTAGE_REASON,
        register: "slack-dispatches",
      }),
    );
    expect(existsSync(join(into, "live"))).toBe(false);
  });

  it("imports a retired wave record once, and a later edit to the file is never read", async () => {
    const home = fresh({ prefix: "sw-stage-home-" });
    const wave = join(home, "live", "slack", "detectives", KEY, "recall-1");
    mkdirSync(wave, { recursive: true });
    writeFileSync(join(wave, "wave.json"), '{"detectives":1}');
    const { stores } = inMemoryTurnStores({ now: () => NOW });
    const first = unwrap(await stores.turnRecords.detectiveWaves.listForAsk({ home, identity: ASK }));
    writeFileSync(join(wave, "wave.json"), '{"detectives":9}');
    const second = unwrap(await stores.turnRecords.detectiveWaves.listForAsk({ home, identity: ASK }));
    expect(first.map((each) => each.wave)).toEqual([{ detectives: 1 }]);
    expect(second.map((each) => each.wave)).toEqual([{ detectives: 1 }]);
  });

  it("refuses a second record of one wave as already existing, writing nothing over the first", async () => {
    const home = fresh({ prefix: "sw-stage-home-" });
    const { stores, fakes } = inMemoryTurnStores({ now: () => NOW });
    const waves = stores.turnRecords.detectiveWaves;
    unwrap(await waves.record({ home, identity: ASK, wave: { detectives: 1 }, waveName: "store-1" }));
    const again = await waves.record({ home, identity: ASK, wave: { detectives: 5 }, waveName: "store-1" });
    expect(unwrapErr(again)).toEqual(
      TurnRecordErrors.alreadyExists({ key: `${KEY}/store-1`, register: "slack-detective-waves" }),
    );
    expect(unwrap(await waves.listForAsk({ home, identity: ASK })).map((each) => each.wave)).toEqual([
      { detectives: 1 },
    ]);
    expect(fakes.detectiveWaves.store.writes).toBe(2);
  });
});
