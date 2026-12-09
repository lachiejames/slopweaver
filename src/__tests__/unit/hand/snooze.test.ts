import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { noteStanding } from "../../../hand/note/standing.js";
import { reconcileHandSteps } from "../../../hand/reconcile.js";
import {
  isSnoozeChoice,
  SNOOZE_MARKER_SUFFIXES,
  snoozeActive,
  snoozeChoiceLabel,
  snoozeChoiceOfSuffix,
  snoozeUntil,
} from "../../../hand/snooze.js";
import { activeSnoozes, readSnoozes, recordSnooze } from "../../../hand/snoozeStore.js";
import { buildHandStep, type HandStep } from "../../../hand/step.js";
import { appendHandRow, readOpenHandSteps } from "../../../hand/store.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { stateHomePaths } from "../../../stateHome.js";
import { handRuntimePaths } from "../../../stateRuntime.js";
import { fileHandRegister } from "../../handRegisterFixture.js";
import { memoryHandStatePorts, unavailableHandSingletonPorts } from "../../handSingletonStoresFixture.js";

/** 15:01 in Melbourne, AEST (+10). */
const PRESSED = "2026-09-19T05:01:07.803Z";
/** The three hand-state stores, one row per home this file mints. */
const PORTS = memoryHandStatePorts();

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "snooze-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

function step(): HandStep {
  return unwrap(
    buildHandStep({
      draft: {
        id: "gcloud-signin",
        postedBy: "workspace:129",
        postedIso: "2026-09-19T04:35:44.113Z",
        unblocks: "handover run datadog-monitor-deploy",
        url: "https://console.cloud.google.com/",
        what: "Sign in to Google Cloud so the monitor deploy can finish",
        witness: "slopweaver hand done gcloud-signin",
      },
    }),
  );
}

/**
 * Write one snooze marker exactly where the panel writes it.
 *
 * @param suffix the marker's suffix, `snooze-1h` and the like
 * @param stamp the bytes the panel wrote: the press instant
 */
function snoozeMarker({ suffix, stamp }: { suffix: string; stamp: string }): string {
  const markerDir = unwrap(handRuntimePaths({ home })).dismissDir;
  mkdirSync(markerDir, { recursive: true });
  const path = join(markerDir, `gcloud-signin.${suffix}`);
  writeFileSync(path, stamp);
  return path;
}

describe("what each snooze answer means", () => {
  it("counts an hour and three hours from the press, never from whenever a reconcile ran", () => {
    expect(unwrap(snoozeUntil({ choice: "1h", id: "x", pressedIso: PRESSED }))).toBe("2026-09-19T06:01:07.803Z");
    expect(unwrap(snoozeUntil({ choice: "3h", id: "x", pressedIso: PRESSED }))).toBe("2026-09-19T08:01:07.803Z");
  });

  it("reads Tomorrow as 09:00 Melbourne on the next calendar day", () => {
    expect(unwrap(snoozeUntil({ choice: "tomorrow", id: "x", pressedIso: PRESSED }))).toBe("2026-09-19T23:00:00.000Z");
  });

  it("reads Tomorrow from a press just after local midnight as the NEXT morning, not eight hours on", () => {
    // 00:30 the next day in Melbourne.
    expect(unwrap(snoozeUntil({ choice: "tomorrow", id: "x", pressedIso: "2026-09-19T14:30:00.000Z" }))).toBe(
      "2026-09-20T23:00:00.000Z",
    );
  });

  it("lands Tomorrow on the right side of the spring-forward night (AEST to AEDT)", () => {
    // 20:00 the evening before under +10; 09:00 the next morning is under +11.
    expect(unwrap(snoozeUntil({ choice: "tomorrow", id: "x", pressedIso: "2026-10-03T10:00:00.000Z" }))).toBe(
      "2026-10-03T22:00:00.000Z",
    );
  });

  it("refuses a press instant that is not a date, naming the step", () => {
    const error = unwrapErr(snoozeUntil({ choice: "1h", id: "gcloud-signin", pressedIso: "" }));
    expect(error.code).toBe("INVALID_SNOOZE");
    expect(error.message).toBe(
      'the snooze on gcloud-signin has no wake time this register can trust: press instant "" is not a date',
    );
  });

  it("knows its own marker suffixes, and nothing else", () => {
    expect(SNOOZE_MARKER_SUFFIXES).toEqual(["snooze-1h", "snooze-3h", "snooze-tomorrow"]);
    expect(snoozeChoiceOfSuffix({ suffix: "snooze-3h" })).toBe("3h");
    expect(snoozeChoiceOfSuffix({ suffix: "snooze-forever" })).toBe(undefined);
    expect(snoozeChoiceOfSuffix({ suffix: "later" })).toBe(undefined);
    expect(isSnoozeChoice("tomorrow")).toBe(true);
    expect(isSnoozeChoice("1d")).toBe(false);
    expect(snoozeChoiceLabel({ choice: "1h" })).toBe("1 hour");
  });

  it("holds until the wake instant and not a millisecond past it", () => {
    const untilIso = "2026-09-19T06:01:07.803Z";
    expect(snoozeActive({ nowIso: "2026-09-19T06:01:07.802Z", untilIso })).toBe(true);
    expect(snoozeActive({ nowIso: untilIso, untilIso })).toBe(false);
  });
});

describe("the snooze store", () => {
  const record = {
    choice: "1h",
    id: "gcloud-signin",
    pressedIso: PRESSED,
    untilIso: "2026-09-19T06:01:07.803Z",
  } as const;

  it("round-trips a record through the store, and reads an absent one as none", async () => {
    expect(unwrap(await PORTS.snoozes.read({ home }))).toEqual({ problems: [], records: [], unreadable: [] });
    unwrap(await recordSnooze({ home, ports: PORTS, record }));
    expect(unwrap(await PORTS.snoozes.read({ home }))).toEqual({ problems: [], records: [record], unreadable: [] });
    expect(unwrap(await PORTS.snoozes.find({ home, id: "gcloud-signin" }))).toEqual(record);
    expect(unwrap(await PORTS.snoozes.find({ home, id: "other" }))).toBe(undefined);
    expect(existsSync(stateHomePaths({ home }).handSnoozesDir)).toBe(false);
  });

  it("departs the step from the push lane's memory BEFORE recording, so its return is an arrival", async () => {
    unwrap(
      await PORTS.pushLedger.record({
        home,
        row: { atIso: PRESSED, outstanding: ["hand:gcloud-signin", "hand:other"], sent: true },
      }),
    );
    unwrap(await recordSnooze({ home, ports: PORTS, record }));
    expect(unwrap(await PORTS.pushLedger.read({ home })).ids).toEqual(["hand:other"]);
  });

  it("records no snooze while the push lane's memory will not answer, so no step wakes into 'already told'", async () => {
    const error = unwrapErr(
      await recordSnooze({ home, ports: { ...PORTS, pushLedger: unavailableHandSingletonPorts().pushLedger }, record }),
    );
    expect(error.code).toBe("HAND_STATE_STORE_UNAVAILABLE");
    expect(unwrap(await PORTS.snoozes.read({ home })).records).toEqual([]);
  });

  it("names a torn retired record, carried into the store as an entry that still holds its step", async () => {
    mkdirSync(stateHomePaths({ home }).handSnoozesDir, { recursive: true });
    writeFileSync(
      join(stateHomePaths({ home }).handSnoozesDir, "gcloud-signin.json"),
      '{"id":"gcloud-signin","choice":"1d"}',
    );
    const read = readSnoozes({ home });
    expect(read.records).toEqual([]);
    expect(read.problems.map((problem) => problem.code)).toEqual(["SNOOZE_STORE"]);
    expect(read.problems[0]!.message).toContain('"1d" is not a snooze choice');
    expect(read.unreadable).toEqual(["gcloud-signin"]);
    expect(unwrap(await PORTS.snoozes.read({ home })).unreadable).toEqual(["gcloud-signin"]);
  });

  it("names a dangling retired record link as unreadable, by the step its entry is for", () => {
    mkdirSync(stateHomePaths({ home }).handSnoozesDir, { recursive: true });
    symlinkSync(join(home, "nowhere.json"), join(stateHomePaths({ home }).handSnoozesDir, "gcloud-signin.json"));
    const read = readSnoozes({ home });
    expect(read.records).toEqual([]);
    expect(read.unreadable).toEqual(["gcloud-signin"]);
    expect(read.problems.map((problem) => problem.code)).toEqual(["SNOOZE_STORE"]);
  });

  it("refuses a retired record naming another step than its file, rather than waking the wrong one", () => {
    mkdirSync(stateHomePaths({ home }).handSnoozesDir, { recursive: true });
    writeFileSync(join(stateHomePaths({ home }).handSnoozesDir, "a.json"), JSON.stringify({ ...record, id: "b" }));
    const read = readSnoozes({ home });
    expect(read.records).toEqual([]);
    expect(read.problems[0]!.message).toContain('the record names step "b", not the one its file is for');
  });

  it("keeps only the snoozes still holding at an instant", () => {
    const active = activeSnoozes({ nowIso: "2026-09-19T06:00:00.000Z", records: [record] });
    expect([...active.keys()]).toEqual(["gcloud-signin"]);
    expect([...activeSnoozes({ nowIso: "2026-09-19T07:00:00.000Z", records: [record] }).keys()]).toEqual([]);
  });
});

describe("a snooze marker, reconciled", () => {
  it("records the snooze from the marker's own press instant and consumes the marker, writing no row", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    const path = snoozeMarker({ stamp: `${PRESSED}\n`, suffix: "snooze-3h" });
    const outcome = unwrap(
      await reconcileHandSteps({
        register: fileHandRegister(),
        bySession: "workspace:129",
        home,
        nowIso: "2026-09-19T07:00:00.000Z",
        state: PORTS,
      }),
    );
    expect(outcome.snoozed).toEqual([
      { choice: "3h", id: "gcloud-signin", pressedIso: PRESSED, untilIso: "2026-09-19T08:01:07.803Z" },
    ]);
    expect(outcome.settled).toEqual([]);
    expect(outcome.deferred).toEqual([]);
    expect(outcome.unrecordedSnoozes).toEqual([]);
    expect(existsSync(path)).toBe(false);
    expect(unwrap(await readOpenHandSteps({ register: fileHandRegister(), home })).steps.map((s) => s.id)).toEqual([
      "gcloud-signin",
    ]);
  });

  it("consumes a snooze on a step no longer open and keeps no record of it", async () => {
    const path = snoozeMarker({ stamp: `${PRESSED}\n`, suffix: "snooze-1h" });
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: PRESSED, state: PORTS }),
    );
    expect(outcome.snoozed).toEqual([]);
    expect(existsSync(path)).toBe(false);
    expect(unwrap(await PORTS.snoozes.read({ home })).records).toEqual([]);
  });

  it("consumes a press whose instant will not read, so the step comes BACK, and names why", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    const path = snoozeMarker({ stamp: "", suffix: "snooze-1h" });
    const outcome = unwrap(
      await reconcileHandSteps({ register: fileHandRegister(), bySession: "s", home, nowIso: PRESSED, state: PORTS }),
    );
    expect(outcome.snoozed).toEqual([]);
    expect(outcome.unrecordedSnoozes.map((problem) => problem.code)).toEqual(["INVALID_SNOOZE"]);
    expect(existsSync(path)).toBe(false);
  });

  it("keeps the marker when the store will not answer, so the note still reads put down", async () => {
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step: step() } }));
    const path = snoozeMarker({ stamp: `${PRESSED}\n`, suffix: "snooze-1h" });
    const outcome = unwrap(
      await reconcileHandSteps({
        bySession: "s",
        home,
        nowIso: PRESSED,
        register: fileHandRegister(),
        state: { ...PORTS, snoozes: unavailableHandSingletonPorts().snoozes },
      }),
    );
    expect(outcome.unrecordedSnoozes.map((problem) => problem.code)).toEqual(["HAND_STATE_STORE_UNAVAILABLE"]);
    expect(existsSync(path)).toBe(true);
    expect(unwrap(await noteStanding({ clock: () => PRESSED, holds: PORTS, home, id: "gcloud-signin" }))).toBe(
      "dismissed",
    );
  });
});

describe("where a snoozed note stands", () => {
  it("reads put down while the snooze holds, and absent once it lapses, so a re-raise brings it back", async () => {
    unwrap(
      await recordSnooze({
        home,
        ports: PORTS,
        record: { choice: "1h", id: "gcloud-signin", pressedIso: PRESSED, untilIso: "2026-09-19T06:01:07.803Z" },
      }),
    );
    expect(
      unwrap(await noteStanding({ clock: () => "2026-09-19T06:00:00.000Z", holds: PORTS, home, id: "gcloud-signin" })),
    ).toBe("dismissed");
    expect(
      unwrap(await noteStanding({ clock: () => "2026-09-19T06:01:07.803Z", holds: PORTS, home, id: "gcloud-signin" })),
    ).toBe("absent");
  });

  it("refuses, never reading absent, while the snooze store will not answer", async () => {
    const error = unwrapErr(
      await noteStanding({
        clock: () => PRESSED,
        holds: { ...PORTS, snoozes: unavailableHandSingletonPorts().snoozes },
        home,
        id: "gcloud-signin",
      }),
    );
    expect(error.code).toBe("HAND_STATE_STORE_UNAVAILABLE");
  });
});
