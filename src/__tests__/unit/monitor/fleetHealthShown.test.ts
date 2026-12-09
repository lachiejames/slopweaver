/**
 * The fleet-health note's memory: kept in its register only after a FIRED pass really posted the card, forgotten when
 * the fleet reads clear, and a register that will not take the change named as a refused row. The retired file is read
 * once, by the import, and a torn one says why.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap } from "../../../lib/result.js";
import { readFleetHealthShown, recordFleetHealthShown, shownOf } from "../../../monitor/fleetHealthShown.js";
import type { PassOutcome } from "../../../monitor/pass.js";
import type { FleetHealthShown, MonitorReading } from "../../../monitor/types.js";
import { stateHomePaths } from "../../../stateHome.js";
import { memoryFleetHealthShownPort, unavailableHandSingletonPorts } from "../../handSingletonStoresFixture.js";
import { FIXTURE_OUTAGE_REASON } from "../../singletonRegisterFixture.js";

const SHOWN: FleetHealthShown = {
  botDown: false,
  broken: ["atlas-hex", "resync-corpus-slack"],
  shownIso: "2026-09-30T00:13:00.000Z",
  signals: ["syncs"],
  yours: ["resync-atlas-xero mon-signin-go-xero-com"],
};

const FIRING: MonitorReading = {
  monitorId: "fleet-unhealthy",
  state: "firing",
  subjects: [
    {
      delivery: { kind: "recut" },
      fleet: {
        delta: {
          bot: "up",
          handMoved: [],
          newlyFailing: SHOWN.broken,
          recovered: [],
          stillFailing: [],
          tripped: ["syncs"],
          untripped: [],
        },
        shown: SHOWN,
      },
      id: "fleet health",
      key: "syncs",
      label: "as of 00:13Z",
    },
  ],
};

describe("shownOf", () => {
  it("accepts a remembered note, sorting its rows and the rows it gave a button", () => {
    expect(
      shownOf({
        value: {
          botDown: true,
          broken: ["b", "a"],
          shownIso: SHOWN.shownIso,
          signals: ["deaths"],
          yours: ["b card-b", "a card-a"],
        },
      }),
    ).toEqual({
      botDown: true,
      broken: ["a", "b"],
      shownIso: SHOWN.shownIso,
      signals: ["deaths"],
      yours: ["a card-a", "b card-b"],
    });
  });

  it("reads a note remembered before notes carried buttons as one that gave none", () => {
    expect(shownOf({ value: { botDown: false, broken: ["a"], shownIso: SHOWN.shownIso, signals: ["syncs"] } })).toEqual(
      { botDown: false, broken: ["a"], shownIso: SHOWN.shownIso, signals: ["syncs"], yours: [] },
    );
  });

  it("refuses anything that is not one", () => {
    expect(
      [
        null,
        { botDown: false, broken: [], shownIso: "not an instant", signals: [] },
        { botDown: "no", broken: [], shownIso: SHOWN.shownIso, signals: [] },
        { botDown: false, broken: [1], shownIso: SHOWN.shownIso, signals: [] },
        { botDown: false, shownIso: SHOWN.shownIso, signals: [] },
        { botDown: false, broken: [], shownIso: SHOWN.shownIso },
        { botDown: false, broken: [], shownIso: SHOWN.shownIso, signals: [], yours: "a card-a" },
      ].map((value) => shownOf({ value })),
    ).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("recordFleetHealthShown", () => {
  let home: string;
  const port = memoryFleetHealthShownPort();
  const POSTED: PassOutcome = {
    actions: [{ detail: "posted", kind: "posted", monitorId: "fleet-unhealthy", stepId: "mon-health-syncs.3" }],
    readings: [FIRING],
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "fleet-shown-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("remembers what a POSTED card showed in the register, and reads it back", async () => {
    expect(await recordFleetHealthShown({ home, outcome: POSTED, port })).toEqual([
      {
        detail: "remembered 2 failing row(s) as shown, so the next note says what changed",
        kind: "noted",
        monitorId: "fleet-unhealthy",
        stepId: "mon-health-syncs.3",
      },
    ]);
    expect(unwrap(await port.read({ home }))).toEqual(SHOWN);
  });

  it("leaves the memory alone when the card was held, so the news waits for the note that shows it", async () => {
    const outcome: PassOutcome = {
      actions: [{ detail: "nothing changed", kind: "held", monitorId: "fleet-unhealthy", stepId: "fleet-unhealthy" }],
      readings: [FIRING],
    };
    expect(await recordFleetHealthShown({ home, outcome, port })).toEqual([]);
    expect(unwrap(await port.read({ home }))).toBe(undefined);
  });

  it("forgets the last note when the fleet reads clear, so its next breakage is news", async () => {
    await recordFleetHealthShown({ home, outcome: POSTED, port });
    const outcome: PassOutcome = { actions: [], readings: [{ monitorId: "fleet-unhealthy", state: "clear" }] };
    expect(await recordFleetHealthShown({ home, outcome, port })).toEqual([]);
    expect(unwrap(await port.read({ home }))).toBe(undefined);
  });

  it("keeps the memory through a pass that could not measure the fleet", async () => {
    await recordFleetHealthShown({ home, outcome: POSTED, port });
    const outcome: PassOutcome = {
      actions: [],
      readings: [{ because: "the ledger would not list", monitorId: "fleet-unhealthy", state: "unmeasurable" }],
    };
    expect(await recordFleetHealthShown({ home, outcome, port })).toEqual([]);
    expect(unwrap(await port.read({ home }))).toEqual(SHOWN);
  });

  it("names a register that will not take the memory as a refused row, on the posted card", async () => {
    const down = unavailableHandSingletonPorts().fleetHealthShown;
    const [row] = await recordFleetHealthShown({ home, outcome: POSTED, port: down });
    expect([row!.kind, row!.stepId, row!.detail.includes(FIXTURE_OUTAGE_REASON)]).toEqual([
      "refused",
      "mon-health-syncs.3",
      true,
    ]);
  });

  it("names a register that will not forget the memory as a refused row, when the fleet read clear", async () => {
    const down = unavailableHandSingletonPorts().fleetHealthShown;
    const outcome: PassOutcome = { actions: [], readings: [{ monitorId: "fleet-unhealthy", state: "clear" }] };
    const [row] = await recordFleetHealthShown({ home, outcome, port: down });
    expect([
      row!.kind,
      row!.detail.startsWith("the fleet read clear but the last note's memory did not clear"),
    ]).toEqual(["refused", true]);
  });
});

describe("readFleetHealthShown — the retired file the register imports once", () => {
  let home: string;
  let path: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "fleet-shown-"));
    path = stateHomePaths({ home }).fleetHealthShownJson;
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("reads no memory, and no problem, when no file was ever written", () => {
    expect(readFleetHealthShown({ home })).toEqual({ problem: undefined, shown: undefined });
  });

  it("reads a remembered note back", () => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(SHOWN));
    expect(readFleetHealthShown({ home })).toEqual({ problem: undefined, shown: SHOWN });
  });

  it("reads a torn memory as none, and says why", () => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "{");
    const read = readFleetHealthShown({ home });
    expect(read.shown).toBe(undefined);
    expect(read.problem).toContain("is not JSON");
  });
});
