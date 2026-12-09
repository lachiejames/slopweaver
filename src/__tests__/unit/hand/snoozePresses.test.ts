import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type NoteMarker, readNoteMarkers } from "../../../hand/note/markers.js";
import { pendingSnoozeRecords, recordSnoozePresses } from "../../../hand/snoozePresses.js";
import { recordSnooze } from "../../../hand/snoozeStore.js";
import { snoozeStoreDomainSeams, snoozeStorePortOver } from "../../../hand/snoozeStorePort.js";
import { unwrap } from "../../../lib/result.js";
import { handRuntimePaths } from "../../../stateRuntime.js";
import { singletonRegister } from "../../../store/singletonRegister.js";
import { memoryHandStatePorts, unavailableHandSingletonPorts } from "../../handSingletonStoresFixture.js";
import { memorySingletonStore, racingSingletonRegisterSeams } from "../../singletonRegisterFixture.js";

/** The three hand-state stores, one row per home this file mints. */
const PORTS = memoryHandStatePorts();

let home = "";
let markerDir = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "presses-"));
  markerDir = unwrap(handRuntimePaths({ home })).dismissDir;
  mkdirSync(markerDir, { recursive: true });
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/**
 * Leave one marker in the directory with the stamp the note writes, and read the directory back.
 *
 * @param name the marker's file name
 * @param stamp what the marker carries
 * @returns every marker now in the directory
 */
function mark({ name, stamp }: { name: string; stamp: string }): readonly NoteMarker[] {
  writeFileSync(join(markerDir, name), `${stamp}\n`);
  return unwrap(readNoteMarkers({ markerDir }));
}

/**
 * The snooze store with another writer landing between every read and compare-and-set, so a record always conflicts.
 *
 * @returns the port
 */
function racingSnoozes(): ReturnType<typeof snoozeStorePortOver> {
  return snoozeStorePortOver({
    register: singletonRegister({
      seams: racingSingletonRegisterSeams({
        ...snoozeStoreDomainSeams(),
        interloper: { entries: {} },
        store: memorySingletonStore(),
      }),
    }),
  });
}

describe("pendingSnoozeRecords", () => {
  it("reads every readable press into the record a reconcile would write, writing nothing", async () => {
    mark({ name: "sign-in.snooze-1h", stamp: "2026-10-04T02:00:00.000Z" });
    mark({ name: "garbled.snooze-1h", stamp: "not an instant" });
    const markers = mark({ name: "approve.done", stamp: "2026-10-04T02:00:00.000Z" });
    expect(pendingSnoozeRecords({ snoozes: markers })).toEqual([
      { choice: "1h", id: "sign-in", pressedIso: "2026-10-04T02:00:00.000Z", untilIso: "2026-10-04T03:00:00.000Z" },
    ]);
    expect(unwrap(await PORTS.snoozes.find({ home, id: "sign-in" }))).toBe(undefined);
  });
});

describe("recordSnoozePresses", () => {
  it("writes only a step's latest press when it carries several, and consumes every one", async () => {
    mark({ name: "sign-in.snooze-3h", stamp: "2026-10-04T01:00:00.000Z" });
    const markers = mark({ name: "sign-in.snooze-1h", stamp: "2026-10-04T02:00:00.000Z" });
    const pass = await recordSnoozePresses({
      home,
      open: new Set(["sign-in"]),
      ports: PORTS,
      prune: true,
      snoozes: markers,
    });
    expect(pass.snoozed).toEqual([
      { choice: "1h", id: "sign-in", pressedIso: "2026-10-04T02:00:00.000Z", untilIso: "2026-10-04T03:00:00.000Z" },
    ]);
    expect(pass.consumed.map((marker) => marker.path).toSorted()).toEqual([
      join(markerDir, "sign-in.snooze-1h"),
      join(markerDir, "sign-in.snooze-3h"),
    ]);
    expect(pass.problems).toEqual([]);
    expect(unwrap(await PORTS.snoozes.find({ home, id: "sign-in" }))!.untilIso).toBe("2026-10-04T03:00:00.000Z");
  });

  it("leaves a stored record that is newer than the press standing, and still consumes the press", async () => {
    unwrap(
      await recordSnooze({
        home,
        ports: PORTS,
        record: {
          choice: "3h",
          id: "sign-in",
          pressedIso: "2026-10-04T05:00:00.000Z",
          untilIso: "2026-10-04T08:00:00.000Z",
        },
      }),
    );
    const markers = mark({ name: "sign-in.snooze-1h", stamp: "2026-10-04T02:00:00.000Z" });
    const pass = await recordSnoozePresses({
      home,
      open: new Set(["sign-in"]),
      ports: PORTS,
      prune: true,
      snoozes: markers,
    });
    expect(pass.snoozed).toEqual([]);
    expect(pass.consumed.map((marker) => marker.id)).toEqual(["sign-in"]);
    expect(unwrap(await PORTS.snoozes.find({ home, id: "sign-in" }))!.untilIso).toBe("2026-10-04T08:00:00.000Z");
  });

  it("names a press whose instant will not read and consumes it, so the step comes back rather than staying away", async () => {
    const markers = mark({ name: "sign-in.snooze-3h", stamp: "" });
    const pass = await recordSnoozePresses({
      home,
      open: new Set(["sign-in"]),
      ports: PORTS,
      prune: true,
      snoozes: markers,
    });
    expect(pass.snoozed).toEqual([]);
    expect(pass.consumed.map((marker) => marker.id)).toEqual(["sign-in"]);
    expect(pass.problems.map((problem) => problem.code)).toEqual(["INVALID_SNOOZE"]);
    expect(unwrap(await PORTS.snoozes.find({ home, id: "sign-in" }))).toBeUndefined();
  });

  it("passes over a Done or Later marker, which is not its to consume", async () => {
    mark({ name: "sign-in.done", stamp: "2026-10-04T02:00:00.000Z" });
    const markers = mark({ name: "other.later", stamp: "2026-10-04T02:00:00.000Z" });
    expect(markers.map((marker) => marker.answer)).toEqual(["later", "done"]);
    const pass = await recordSnoozePresses({
      home,
      open: new Set(["sign-in"]),
      ports: PORTS,
      prune: true,
      snoozes: markers,
    });
    expect(pass).toEqual({ consumed: [], problems: [], snoozed: [] });
  });

  it("consumes no readable press and records nothing while the snooze store will not answer", async () => {
    const markers = mark({ name: "sign-in.snooze-1h", stamp: "2026-10-04T02:00:00.000Z" });
    const pass = await recordSnoozePresses({
      home,
      open: new Set(["sign-in"]),
      ports: { ...PORTS, snoozes: unavailableHandSingletonPorts().snoozes },
      prune: true,
      snoozes: markers,
    });
    expect(pass.consumed).toEqual([]);
    expect(pass.snoozed).toEqual([]);
    expect(pass.problems.map((problem) => problem.code)).toEqual(["HAND_STATE_STORE_UNAVAILABLE"]);
  });

  it("departs the push memory first, and keeps the marker when the snooze's own write then conflicts", async () => {
    unwrap(
      await PORTS.pushLedger.record({
        home,
        row: { atIso: "2026-10-04T01:00:00.000Z", outstanding: ["hand:sign-in"], sent: true },
      }),
    );
    const markers = mark({ name: "sign-in.snooze-1h", stamp: "2026-10-04T02:00:00.000Z" });
    const pass = await recordSnoozePresses({
      home,
      open: new Set(["sign-in"]),
      ports: { pushLedger: PORTS.pushLedger, snoozes: racingSnoozes() },
      prune: true,
      snoozes: markers,
    });
    expect(pass.consumed).toEqual([]);
    expect(pass.problems.map((problem) => problem.code)).toEqual(["HAND_STATE_REVISION_CONFLICT"]);
    // The next push may repeat the banner; it can never omit the step's return.
    expect(unwrap(await PORTS.pushLedger.read({ home })).ids).toEqual([]);
  });
});
