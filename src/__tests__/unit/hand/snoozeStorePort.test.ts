/*
 * The owner's snoozes over the REAL register orchestration and an in-memory row: an absent directory imports an empty
 * row at revision 1, a record appearing after that is never read, a present directory imports every record AND every
 * unreadable file (which stays present and holding its step down), a change is one read and one compare-and-set
 * returned on conflict without a retry, and an outage is a typed refusal — never "awake".
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { SnoozeRecord } from "../../../hand/snoozeStore.js";
import { snoozeStoreDomainSeams, snoozeStorePortOver } from "../../../hand/snoozeStorePort.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { stateHomePaths } from "../../../stateHome.js";
import { singletonRegister } from "../../../store/singletonRegister.js";
import { memorySnoozeStorePort, unavailableHandSingletonPorts } from "../../handSingletonStoresFixture.js";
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
  const home = mkdtempSync(join(tmpdir(), "sw-snoozestore-"));
  homes.push(home);
  return home;
}

function snooze({ id }: { id: string }): SnoozeRecord {
  return { choice: "1h", id, pressedIso: "2026-12-09T08:00:00.000Z", untilIso: "2026-12-09T09:00:00.000Z" };
}

function retire({ home, name, text }: { home: string; name: string; text: string }): void {
  const dir = stateHomePaths({ home }).handSnoozesDir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
}

describe("the snooze store's port", () => {
  it("imports an absent directory as an empty row at revision 1, holding nothing", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const read = unwrap(await memorySnoozeStorePort({ store }).read({ home }));
    expect([read, store.rows.get(home)]).toEqual([
      { problems: [], records: [], unreadable: [] },
      { document: { entries: {} }, revision: 1 },
    ]);
  });

  it("never reads a record that appears after the empty row", async () => {
    const home = freshHome();
    const port = memorySnoozeStorePort();
    unwrap(await port.read({ home }));
    retire({ home, name: "sign-in.json", text: JSON.stringify(snooze({ id: "sign-in" })) });
    expect([
      unwrap(await port.stands({ home, id: "sign-in" })),
      unwrap(await port.find({ home, id: "sign-in" })),
    ]).toEqual([false, undefined]);
  });

  it("imports every record and keeps an unreadable file present, holding its step and named", async () => {
    const home = freshHome();
    retire({ home, name: "sign-in.json", text: JSON.stringify(snooze({ id: "sign-in" })) });
    retire({ home, name: "torn.json", text: "{" });
    const port = memorySnoozeStorePort();
    const read = unwrap(await port.read({ home }));
    const found = await port.find({ home, id: "torn" });
    expect([
      read.records.map((record) => record.id),
      read.unreadable,
      read.problems.map((problem) => problem.code),
      unwrap(await port.stands({ home, id: "torn" })),
      unwrapErr(found).code,
    ]).toEqual([["sign-in"], ["torn"], ["SNOOZE_STORE"], true, "SNOOZE_STORE"]);
  });

  it("holds a stored record filed under another step's key down, as unreadable", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { entries: { "sign-in": { value: snooze({ id: "other" }) } } }, revision: 1 });
    const read = unwrap(await memorySnoozeStorePort({ store }).read({ home }));
    expect([read.records, read.unreadable]).toEqual([[], ["sign-in"]]);
  });

  it("records a snooze, finds it, and forgets it", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memorySnoozeStorePort({ store });
    unwrap(await port.record({ home, record: snooze({ id: "sign-in" }) }));
    const found = unwrap(await port.find({ home, id: "sign-in" }));
    const forgot = unwrap(await port.forget({ home, id: "sign-in" }));
    expect([found, forgot, unwrap(await port.stands({ home, id: "sign-in" })), store.rows.get(home)!.revision]).toEqual(
      [snooze({ id: "sign-in" }), true, false, 3],
    );
  });

  it("forgets an absent step without writing", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const forgot = unwrap(await memorySnoozeStorePort({ store }).forget({ home, id: "sign-in" }));
    expect([forgot, store.rows.get(home)!.revision, store.opened]).toEqual([false, 1, 1]);
  });

  it("returns a conflict after one read and one compare-and-set, never retrying", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { entries: {} }, revision: 1 });
    const interloper = { entries: { other: { value: snooze({ id: "other" }) } } };
    const port = snoozeStorePortOver({
      register: singletonRegister({
        seams: racingSingletonRegisterSeams({ ...snoozeStoreDomainSeams(), interloper, store }),
      }),
    });
    const written = await port.record({ home, record: snooze({ id: "sign-in" }) });
    expect([unwrapErr(written).code, store.opened, store.rows.get(home)]).toEqual([
      "HAND_STATE_REVISION_CONFLICT",
      2,
      { document: interloper, revision: 2 },
    ]);
  });

  it("keeps the conflict, never an outage, when the connection then fails to close", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { entries: {} }, revision: 1 });
    const racing = racingSingletonRegisterSeams({
      ...snoozeStoreDomainSeams(),
      interloper: { entries: { other: { value: snooze({ id: "other" }) } } },
      store,
    });
    const port = snoozeStorePortOver({
      register: singletonRegister({
        seams: {
          ...racing,
          // The read's connection closes cleanly; only the compare-and-set's (the second opened) fails to close.
          connect: async (request) =>
            (await racing.connect(request)).map((rows) =>
              store.opened < 2 ? rows : { ...rows, close: () => Promise.reject(new Error("the socket went away")) },
            ),
        },
      }),
    });
    const written = await port.record({ home, record: snooze({ id: "sign-in" }) });
    expect(unwrapErr(written).code).toBe("HAND_STATE_REVISION_CONFLICT");
  });

  it("refuses a stored document whose envelope is not a keyed one", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { entries: { "sign-in": { neither: true } } }, revision: 2 });
    expect(unwrapErr(await memorySnoozeStorePort({ store }).read({ home })).code).toBe("HAND_STATE_INVALID");
  });

  it("refuses every lookup during an outage, never reading the step as awake", async () => {
    const home = freshHome();
    retire({ home, name: "sign-in.json", text: JSON.stringify(snooze({ id: "sign-in" })) });
    const port = unavailableHandSingletonPorts().snoozes;
    const codes = [
      unwrapErr(await port.read({ home })).code,
      unwrapErr(await port.stands({ home, id: "sign-in" })).code,
      unwrapErr(await port.find({ home, id: "sign-in" })).code,
      unwrapErr(await port.forget({ home, id: "sign-in" })).code,
    ];
    expect(codes).toEqual(Array.from({ length: 4 }, () => "HAND_STATE_STORE_UNAVAILABLE"));
    expect(unwrapErr(await port.read({ home })).message).toContain(FIXTURE_OUTAGE_REASON);
  });
});
