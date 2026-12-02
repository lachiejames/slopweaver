/**
 * `fleet resume --dry-run`'s fleet store: a port over {@link inertFleetSeams} reads a journal the store already holds
 * and refuses, by name, every row write — the one-time import of a journal never imported included.
 */
import { rmSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { inertFleetSeams } from "../../../../../cli/commands/fleet/resumeReadDeps.js";
import { storeFleetPort } from "../../../../../fleet/storePort.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { memoryFleetPort, memoryFleetSeams, memoryFleetStore } from "../../../../fleetStoreFixture.js";
import { makeHome } from "./fleetKit.js";

let home = "";

beforeEach(() => {
  home = makeHome();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

describe("inertFleetSeams", () => {
  it("refuses to import a journal the store never imported, naming the write and storing nothing", async () => {
    const store = memoryFleetStore();
    const tripped: string[] = [];
    const fleet = storeFleetPort({ seams: inertFleetSeams({ base: memoryFleetSeams({ store }), tripped }) });
    const read = await fleet.readResumeJournal({ home });
    expect(unwrapErr(read).code).toBe("STORE_UNAVAILABLE");
    expect(tripped).toEqual(["fleet store import the resume journal"]);
    expect(store.homes.get(home)!.journals.size).toBe(0);
  });

  it("reads a journal the store already holds, tripping nothing, and refuses a configuration write", async () => {
    const store = memoryFleetStore();
    unwrap(await memoryFleetPort({ store }).readResumeJournal({ home }));
    const tripped: string[] = [];
    const fleet = storeFleetPort({ seams: inertFleetSeams({ base: memoryFleetSeams({ store }), tripped }) });
    expect(unwrap(await fleet.readResumeJournal({ home })).events).toEqual([]);
    expect(tripped).toEqual([]);
    const wrote = await fleet.writeConfig({ config: { capacity: 3, schemaVersion: 1 }, home });
    expect(unwrapErr(wrote).code).toBe("STORE_UNAVAILABLE");
    expect([tripped, store.homes.get(home)!.config]).toEqual([["fleet store insert the configuration"], undefined]);
  });
});
