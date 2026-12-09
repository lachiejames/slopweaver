/*
 * The fleet-health note's memory over the REAL register orchestration and an in-memory row: an absent file imports an
 * empty row at revision 1, a file appearing after that is never read, a present file imports once and a malformed one
 * refuses the import, a replace is one read and one compare-and-set returned on conflict without a retry and writes
 * nothing when unchanged, and an outage is a typed refusal — never "no memory", which would be first-note news.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import { fleetHealthShownDomainSeams, fleetHealthShownPortOver } from "../../../monitor/fleetHealthShownStore.js";
import type { FleetHealthShown } from "../../../monitor/types.js";
import { stateHomePaths } from "../../../stateHome.js";
import { singletonRegister } from "../../../store/singletonRegister.js";
import { memoryFleetHealthShownPort, unavailableHandSingletonPorts } from "../../handSingletonStoresFixture.js";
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
  const home = mkdtempSync(join(tmpdir(), "sw-fleetstore-"));
  homes.push(home);
  return home;
}

function retire({ home, text }: { home: string; text: string }): string {
  const path = stateHomePaths({ home }).fleetHealthShownJson;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

const SHOWN: FleetHealthShown = {
  botDown: false,
  broken: ["listener"],
  shownIso: "2026-12-09T08:00:00.000Z",
  signals: ["listener stalled"],
  yours: [],
};

describe("the fleet-health memory's store port", () => {
  it("imports an absent file as an empty row at revision 1, no memory", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const read = unwrap(await memoryFleetHealthShownPort({ store }).read({ home }));
    expect([read, store.rows.get(home)]).toEqual([undefined, { document: { shown: null }, revision: 1 }]);
  });

  it("never reads a memory that appears after the empty row", async () => {
    const home = freshHome();
    const port = memoryFleetHealthShownPort();
    unwrap(await port.read({ home }));
    retire({ home, text: JSON.stringify(SHOWN) });
    expect(unwrap(await port.read({ home }))).toBeUndefined();
  });

  it("imports a present memory once", async () => {
    const home = freshHome();
    retire({ home, text: JSON.stringify(SHOWN) });
    expect(unwrap(await memoryFleetHealthShownPort().read({ home }))).toEqual(SHOWN);
  });

  it("refuses the import of a malformed memory, naming the file and creating no row", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const path = retire({ home, text: "{" });
    const refused = unwrapErr(await memoryFleetHealthShownPort({ store }).read({ home }));
    expect([refused.code, store.rows.has(home)]).toEqual(["MONITOR_REGISTER_INVALID", false]);
    expect(refused.message).toContain(path);
  });

  it("remembers a shown note and forgets it, writing nothing when unchanged", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryFleetHealthShownPort({ store });
    unwrap(await port.replace({ home, shown: SHOWN }));
    const remembered = unwrap(await port.read({ home }));
    unwrap(await port.replace({ home, shown: SHOWN }));
    unwrap(await port.replace({ home, shown: undefined }));
    expect([remembered, unwrap(await port.read({ home })), store.rows.get(home)!.revision]).toEqual([
      SHOWN,
      undefined,
      3,
    ]);
  });

  it("returns a conflict after one read and one compare-and-set, never retrying", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { shown: null }, revision: 1 });
    const interloper = { shown: { ...SHOWN, broken: ["bot"] } };
    const port = fleetHealthShownPortOver({
      register: singletonRegister({
        seams: racingSingletonRegisterSeams({ ...fleetHealthShownDomainSeams(), interloper, store }),
      }),
    });
    const written = await port.replace({ home, shown: SHOWN });
    expect([unwrapErr(written).code, store.opened, store.rows.get(home)]).toEqual([
      "MONITOR_REGISTER_CONFLICT",
      2,
      { document: interloper, revision: 2 },
    ]);
  });

  it("refuses a stored memory that is not a remembered note", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { shown: { botDown: "no" } }, revision: 1 });
    expect(unwrapErr(await memoryFleetHealthShownPort({ store }).read({ home })).code).toBe("MONITOR_REGISTER_INVALID");
  });

  it("refuses during an outage, never answering no memory", async () => {
    const home = freshHome();
    retire({ home, text: JSON.stringify(SHOWN) });
    const port = unavailableHandSingletonPorts().fleetHealthShown;
    const read = unwrapErr(await port.read({ home }));
    expect([read.code, unwrapErr(await port.replace({ home, shown: undefined })).code]).toEqual([
      "MONITOR_REGISTER_UNAVAILABLE",
      "MONITOR_REGISTER_UNAVAILABLE",
    ]);
    expect(read.message).toContain(FIXTURE_OUTAGE_REASON);
  });
});
