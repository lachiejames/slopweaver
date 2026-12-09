/*
 * The owner's two kind answers over the REAL register orchestration and an in-memory row: an absent directory imports
 * an empty row at revision 1, a record appearing after that is never read, a malformed record — imported or stored —
 * stays present and suppressive, a change is one read and one compare-and-set returned on conflict without a retry,
 * and an outage is a typed refusal — never "unmuted" or "not held".
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import type { EscalationHold } from "../../../monitor/escalationHolds.js";
import {
  ESCALATION_HOLD_ANSWERS,
  kindAnswerDomainSeams,
  kindAnswerStorePortOver,
  NOTE_MUTE_ANSWERS,
} from "../../../monitor/kindAnswerStore.js";
import type { NoteMute } from "../../../monitor/noteMutes.js";
import { stateHomePaths } from "../../../stateHome.js";
import { singletonRegister } from "../../../store/singletonRegister.js";
import { memoryKindAnswerStorePort, unavailableHandSingletonPorts } from "../../handSingletonStoresFixture.js";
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
  const home = mkdtempSync(join(tmpdir(), "sw-kindstore-"));
  homes.push(home);
  return home;
}

const MUTE: NoteMute = {
  from: { kind: "command" },
  monitorId: "fleet-unhealthy",
  mutedIso: "2026-12-09T08:00:00.000Z",
};
const HOLD: EscalationHold = {
  base: "mon-fleet-acme",
  monitorId: "fleet-unhealthy",
  pressedIso: "2026-12-09T08:00:00.000Z",
  state: { kind: "pending" },
  stepId: "mon-fleet-acme",
};

function retire({ dir, name, text }: { dir: string; name: string; text: string }): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
}

describe("the note-mute store's port", () => {
  it("imports an absent directory as an empty row at revision 1", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const read = unwrap(await memoryKindAnswerStorePort({ domain: NOTE_MUTE_ANSWERS, store }).read({ home }));
    expect([read, store.rows.get(home)]).toEqual([
      { problems: [], records: [], unreadable: [] },
      { document: { entries: {} }, revision: 1 },
    ]);
  });

  it("never reads a mute that appears after the empty row", async () => {
    const home = freshHome();
    const port = memoryKindAnswerStorePort({ domain: NOTE_MUTE_ANSWERS });
    unwrap(await port.read({ home }));
    retire({
      dir: stateHomePaths({ home }).handNoteMutesDir,
      name: "fleet-unhealthy.json",
      text: JSON.stringify(MUTE),
    });
    expect(unwrap(await port.stands({ home, key: "fleet-unhealthy" }))).toBe(false);
  });

  it("imports every mute, and keeps a torn one present and suppressive", async () => {
    const home = freshHome();
    const dir = stateHomePaths({ home }).handNoteMutesDir;
    retire({ dir, name: "fleet-unhealthy.json", text: JSON.stringify(MUTE) });
    retire({ dir, name: "recipe-stopped.json", text: "{" });
    const port = memoryKindAnswerStorePort({ domain: NOTE_MUTE_ANSWERS });
    const read = unwrap(await port.read({ home }));
    expect([
      read.records,
      read.unreadable,
      read.problems.map((problem) => problem.code),
      unwrap(await port.stands({ home, key: "recipe-stopped" })),
    ]).toEqual([[MUTE], ["recipe-stopped"], ["KIND_ANSWER_STORE"], true]);
  });

  it("refuses the import of a directory that will not list, creating no row", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const dir = stateHomePaths({ home }).handNoteMutesDir;
    mkdirSync(join(dir, ".."), { recursive: true });
    writeFileSync(dir, "a file where the directory belongs");
    const read = await memoryKindAnswerStorePort({ domain: NOTE_MUTE_ANSWERS, store }).read({ home });
    expect([unwrapErr(read).code, store.rows.has(home)]).toEqual(["KIND_ANSWER_STORE", false]);
  });

  it("records a mute and forgets it, and forgetting an absent one writes nothing", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryKindAnswerStorePort({ domain: NOTE_MUTE_ANSWERS, store });
    unwrap(await port.record({ home, key: MUTE.monitorId, value: MUTE }));
    const recorded = unwrap(await port.read({ home })).records;
    const forgot = [
      unwrap(await port.forget({ home, key: MUTE.monitorId })),
      unwrap(await port.forget({ home, key: MUTE.monitorId })),
    ];
    expect([recorded, forgot, store.rows.get(home)!.revision]).toEqual([[MUTE], [true, false], 3]);
  });

  it("returns a conflict after one read and one compare-and-set, never retrying", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { entries: {} }, revision: 1 });
    const interloper = { entries: { "recipe-stopped": { unreadable: "torn" } } };
    const port = kindAnswerStorePortOver({
      domain: NOTE_MUTE_ANSWERS,
      register: singletonRegister({
        seams: racingSingletonRegisterSeams({
          ...kindAnswerDomainSeams({ domain: NOTE_MUTE_ANSWERS }),
          interloper,
          store,
        }),
      }),
    });
    const written = await port.record({ home, key: MUTE.monitorId, value: MUTE });
    expect([unwrapErr(written).code, store.opened, store.rows.get(home)]).toEqual([
      "MONITOR_REGISTER_CONFLICT",
      2,
      { document: interloper, revision: 2 },
    ]);
  });

  it("refuses every question during an outage, never reading a kind as unmuted", async () => {
    const home = freshHome();
    const port = unavailableHandSingletonPorts().noteMutes;
    const stands = unwrapErr(await port.stands({ home, key: "fleet-unhealthy" }));
    expect([stands.code, unwrapErr(await port.read({ home })).code]).toEqual([
      "MONITOR_REGISTER_UNAVAILABLE",
      "MONITOR_REGISTER_UNAVAILABLE",
    ]);
    expect(stands.message).toContain(FIXTURE_OUTAGE_REASON);
  });
});

describe("the escalation-hold store's port", () => {
  it("imports an absent directory as an empty row at revision 1", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    unwrap(await memoryKindAnswerStorePort({ domain: ESCALATION_HOLD_ANSWERS, store }).read({ home }));
    expect(store.rows.get(home)).toEqual({ document: { entries: {} }, revision: 1 });
  });

  it("imports a hold, and holds a stored record naming another subject down as unreadable", async () => {
    const home = freshHome();
    retire({
      dir: stateHomePaths({ home }).handEscalationHoldsDir,
      name: `${HOLD.base}.json`,
      text: JSON.stringify(HOLD),
    });
    const store = memorySingletonStore();
    const port = memoryKindAnswerStorePort({ domain: ESCALATION_HOLD_ANSWERS, store });
    const imported = unwrap(await port.read({ home })).records;
    unwrap(await port.record({ home, key: "mon-fleet-other", value: HOLD }));
    const read = unwrap(await port.read({ home }));
    expect([
      imported,
      read.records,
      read.unreadable,
      unwrap(await port.stands({ home, key: "mon-fleet-other" })),
    ]).toEqual([[HOLD], [HOLD], ["mon-fleet-other"], true]);
  });

  it("refuses a stored document whose envelope is not a keyed one", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { entries: "mon-fleet-acme" }, revision: 1 });
    const read = await memoryKindAnswerStorePort({ domain: ESCALATION_HOLD_ANSWERS, store }).read({ home });
    expect(unwrapErr(read).code).toBe("MONITOR_REGISTER_INVALID");
  });

  it("refuses during an outage, never inferring an absent hold", async () => {
    const port = unavailableHandSingletonPorts().escalationHolds;
    expect(unwrapErr(await port.stands({ home: freshHome(), key: HOLD.base })).code).toBe(
      "MONITOR_REGISTER_UNAVAILABLE",
    );
  });
});
