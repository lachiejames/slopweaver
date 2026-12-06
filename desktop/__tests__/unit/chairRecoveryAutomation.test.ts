/**
 * The app's half of bringing a down supervisor back by itself: a `fleet chair --json` reading parsed strictly (and
 * against what the CLI really prints), one reserved attempt per outage after two down readings, a booting or unknown
 * reading that breaks the streak and keeps every attempt, a live one that ends every outage, the saved memory read
 * back strictly, and the menu bar's lines.
 *
 * The incident this holds down: an Update quit the app, the chair ended with it, and the app read it down for
 * 27 hours without starting anything. `the incident's readings reserve exactly one pass` is that sequence; `keys that
 * alternate never start a second pass for one` is Codex review pass 1's counterexample to the first shape.
 */
import { describe, expect, it } from "vitest";

import { fleetChairReportOf } from "../../../src/fleet/fleetChairReport";
import { unwrap, unwrapErr } from "../../../src/lib/result";

import {
  ALREADY_RUNNING_LINE,
  attemptAfterPass,
  type ChairRecoveryMemory,
  chairRecoveryTrayLines,
  decodeChairRecoveryMemory,
  type FleetChairReading,
  INTERRUPTED_LINE,
  NO_CHAIR_OUTAGE,
  parseFleetChair,
  RESERVED_LINE,
  settleInterruptedAttempt,
  stepChairRecovery,
  withChairRecoveryAttempt,
} from "../../src/chairRecoveryAutomation";

const NOW = "2026-12-04T23:46:00.000Z";

const DOWN: FleetChairReading = {
  kind: "down",
  outageKey: "app:7b6494b9",
  why: "the desktop app no longer runs the supervisor on app:7b6494b9",
};
const NO_PIN: FleetChairReading = { kind: "down", outageKey: "no-pin", why: "no supervisor is pinned" };
const BOOTING: FleetChairReading = { kind: "booting", why: "a new supervisor is starting" };
const LIVE: FleetChairReading = { kind: "live", why: "the supervisor runs on app:new" };

const RESERVED_ATTEMPT = { atIso: NOW, key: "app:7b6494b9", line: RESERVED_LINE, outcome: "reserved" } as const;

/** Apply readings in order from a memory, collecting whether each reserved. */
function readAll({
  memory,
  readings,
}: {
  memory: ChairRecoveryMemory;
  readings: readonly (FleetChairReading | undefined)[];
}): { readonly memory: ChairRecoveryMemory; readonly reserved: readonly boolean[] } {
  let current = memory;
  const reserved: boolean[] = [];
  for (const reading of readings) {
    const step = stepChairRecovery({ memory: current, nowIso: NOW, reading });
    current = step.memory;
    reserved.push(step.reserve);
  }
  return { memory: current, reserved };
}

describe("parseFleetChair", () => {
  it("reads what the CLI prints for a down app chair, key and all", () => {
    const text = `${JSON.stringify(
      fleetChairReportOf({
        verdict: { kind: "down", target: { appSessionId: "7b6494b9", kind: "app" }, why: "it ended" },
      }),
    )}\n`;
    expect(unwrap(parseFleetChair({ text }))).toEqual({ kind: "down", outageKey: "app:7b6494b9", why: "it ended" });
  });

  it("reads what the CLI prints for a live chair, with no key", () => {
    const text = JSON.stringify(fleetChairReportOf({ verdict: { kind: "live", label: "app:x" } }));
    expect(unwrap(parseFleetChair({ text }))).toEqual({ kind: "live", why: "the supervisor runs on app:x" });
  });

  it("reads a cmux key and the no-pin key", () => {
    const cmux = parseFleetChair({
      text: JSON.stringify({ kind: "down", outageKey: "cmux:AAAA", schemaVersion: 1, why: "gone" }),
    });
    const none = parseFleetChair({
      text: JSON.stringify({ kind: "down", outageKey: "no-pin", schemaVersion: 1, why: "no supervisor is pinned" }),
    });
    expect(unwrap(cmux)).toEqual({ kind: "down", outageKey: "cmux:AAAA", why: "gone" });
    expect(unwrap(none)).toEqual({ kind: "down", outageKey: "no-pin", why: "no supervisor is pinned" });
  });

  it("refuses a down reading with no key, an empty key, or an unknown prefix", () => {
    const missing = parseFleetChair({ text: JSON.stringify({ kind: "down", schemaVersion: 1, why: "x" }) });
    const empty = parseFleetChair({
      text: JSON.stringify({ kind: "down", outageKey: "app:", schemaVersion: 1, why: "x" }),
    });
    const other = parseFleetChair({
      text: JSON.stringify({ kind: "down", outageKey: "pid:4", schemaVersion: 1, why: "x" }),
    });
    expect(unwrapErr(missing)).toBe("fleet chair read the chair down without a key this app reads");
    expect(unwrapErr(empty)).toBe("fleet chair read the chair down without a key this app reads");
    expect(unwrapErr(other)).toBe("fleet chair read the chair down without a key this app reads");
  });

  it("refuses a key on a reading that is not down", () => {
    const keyed = parseFleetChair({
      text: JSON.stringify({ kind: "live", outageKey: "no-pin", schemaVersion: 1, why: "x" }),
    });
    expect(unwrapErr(keyed)).toBe("fleet chair keyed a chair that is not down");
  });

  it("refuses another schema, a second line, no JSON and an unknown kind", () => {
    expect(unwrapErr(parseFleetChair({ text: JSON.stringify({ kind: "live", schemaVersion: 2, why: "x" }) }))).toBe(
      "fleet chair printed a document of another schema",
    );
    expect(unwrapErr(parseFleetChair({ text: '{"a":1}\n{"b":2}\n' }))).toBe("fleet chair printed 2 lines, not one");
    expect(unwrapErr(parseFleetChair({ text: "supervisor live: x" }))).toBe("fleet chair printed no JSON document");
    expect(unwrapErr(parseFleetChair({ text: JSON.stringify({ kind: "gone", schemaVersion: 1, why: "x" }) }))).toBe(
      "fleet chair's reading is not the shape this app reads",
    );
  });
});

describe("stepChairRecovery", () => {
  it("the incident's readings reserve exactly one pass, on the second down reading", () => {
    const { memory, reserved } = readAll({ memory: NO_CHAIR_OUTAGE, readings: [DOWN, DOWN, DOWN, DOWN, DOWN] });
    expect(reserved).toEqual([false, true, false, false, false]);
    expect(memory).toEqual({
      attempts: [RESERVED_ATTEMPT],
      streak: { consecutiveDown: 5, key: "app:7b6494b9" },
      version: 1,
    });
  });

  it("never reserves on one down reading between booting ones, so a hand-off in flight is not raced", () => {
    const { reserved } = readAll({ memory: NO_CHAIR_OUTAGE, readings: [DOWN, BOOTING, DOWN, undefined, DOWN] });
    expect(reserved).toEqual([false, false, false, false, false]);
  });

  it("does not press again when the successor boots and never takes the pin", () => {
    const { reserved } = readAll({
      memory: NO_CHAIR_OUTAGE,
      readings: [DOWN, DOWN, BOOTING, BOOTING, DOWN, DOWN, DOWN],
    });
    expect(reserved).toEqual([false, true, false, false, false, false, false]);
  });

  it("keys that alternate never start a second pass for one, with no live reading between", () => {
    const { memory, reserved } = readAll({
      memory: NO_CHAIR_OUTAGE,
      readings: [DOWN, DOWN, NO_PIN, DOWN, DOWN, NO_PIN, NO_PIN, DOWN, DOWN],
    });
    expect(reserved).toEqual([false, true, false, false, false, false, true, false, false]);
    expect(memory.attempts).toEqual([RESERVED_ATTEMPT, { ...RESERVED_ATTEMPT, key: "no-pin" }]);
  });

  it("gives a different chair its own attempt, keeping the first one's", () => {
    const { memory, reserved } = readAll({ memory: NO_CHAIR_OUTAGE, readings: [DOWN, DOWN, NO_PIN] });
    expect(reserved).toEqual([false, true, false]);
    expect(memory).toEqual({
      attempts: [RESERVED_ATTEMPT],
      streak: { consecutiveDown: 1, key: "no-pin" },
      version: 1,
    });
  });

  it("ends every outage on a live reading, so a later outage of the same chair gets its own pass", () => {
    const { memory, reserved } = readAll({ memory: NO_CHAIR_OUTAGE, readings: [DOWN, DOWN, LIVE, DOWN, DOWN] });
    expect(reserved).toEqual([false, true, false, false, true]);
    expect(memory.attempts).toEqual([RESERVED_ATTEMPT]);
  });

  it("breaks the streak on a booting reading and keeps the attempt", () => {
    const { memory } = readAll({ memory: NO_CHAIR_OUTAGE, readings: [DOWN, DOWN, BOOTING] });
    expect(memory).toEqual({ attempts: [RESERVED_ATTEMPT], streak: null, version: 1 });
  });

  it("keeps nothing on a failed read with no outage, and returns the same memory", () => {
    const step = stepChairRecovery({ memory: NO_CHAIR_OUTAGE, nowIso: NOW, reading: undefined });
    expect(step.reserve).toBe(false);
    expect(step.memory).toBe(NO_CHAIR_OUTAGE);
  });
});

describe("withChairRecoveryAttempt", () => {
  const reserved = readAll({ memory: NO_CHAIR_OUTAGE, readings: [DOWN, DOWN] }).memory;

  it("records what the pass came to on its own outage", () => {
    const attempt = { atIso: NOW, line: "a new supervisor started", outcome: "finished" } as const;
    expect(withChairRecoveryAttempt({ attempt, key: "app:7b6494b9", memory: reserved })).toEqual({
      attempts: [{ ...attempt, key: "app:7b6494b9" }],
      streak: { consecutiveDown: 2, key: "app:7b6494b9" },
      version: 1,
    });
  });

  it("re-arms the outage when another process held the lock, so the next down reading reserves again", () => {
    const rearmed = withChairRecoveryAttempt({ attempt: undefined, key: "app:7b6494b9", memory: reserved });
    expect(rearmed.attempts).toEqual([]);
    expect(stepChairRecovery({ memory: rearmed, nowIso: NOW, reading: DOWN }).reserve).toBe(true);
  });

  it("leaves a different outage's attempt alone, and puts the newest last", () => {
    const attempt = { atIso: NOW, line: "x", outcome: "failed" } as const;
    expect(withChairRecoveryAttempt({ attempt, key: "no-pin", memory: reserved }).attempts).toEqual([
      RESERVED_ATTEMPT,
      { ...attempt, key: "no-pin" },
    ]);
  });
});

describe("attemptAfterPass", () => {
  it("records a restarted chair as finished, by the chair's own line", () => {
    const chair = {
      outcome: "restarted",
      reason: "the supervisor restarted on Claude plan claude-1",
      restarts: [],
    } as const;
    expect(attemptAfterPass({ end: { chair, kind: "chair" }, nowIso: NOW })).toEqual({
      atIso: NOW,
      line: "Supervisor: restarted. The supervisor restarted on Claude plan claude-1",
      outcome: "finished",
    });
  });

  it("records a chair the pass left down as failed, so the menu says so", () => {
    const chair = { outcome: "not-restarted", reason: "no plan passed", restarts: [] } as const;
    expect(attemptAfterPass({ end: { chair, kind: "chair" }, nowIso: NOW })).toEqual({
      atIso: NOW,
      line: "Supervisor: not restarted. No plan passed",
      outcome: "failed",
    });
  });

  it("records a pass already running as the outage's attempt, and a pass with no result as failed", () => {
    expect(attemptAfterPass({ end: { kind: "already-running" }, nowIso: NOW })).toEqual({
      atIso: NOW,
      line: ALREADY_RUNNING_LINE,
      outcome: "finished",
    });
    expect(attemptAfterPass({ end: { kind: "failed", why: "timed out" }, nowIso: NOW })).toEqual({
      atIso: NOW,
      line: "timed out",
      outcome: "failed",
    });
  });
});

describe("settleInterruptedAttempt", () => {
  it("reads every reservation the app stopped during as failed, never pressed again", () => {
    const reserved = readAll({ memory: NO_CHAIR_OUTAGE, readings: [DOWN, DOWN, NO_PIN, NO_PIN] }).memory;
    const settled = settleInterruptedAttempt({ memory: reserved, nowIso: "2026-12-05T00:00:00.000Z" });
    const failed = { atIso: "2026-12-05T00:00:00.000Z", line: INTERRUPTED_LINE, outcome: "failed" } as const;
    expect(settled.attempts).toEqual([
      { ...failed, key: "app:7b6494b9" },
      { ...failed, key: "no-pin" },
    ]);
    expect(stepChairRecovery({ memory: settled, nowIso: NOW, reading: DOWN }).reserve).toBe(false);
  });

  it("leaves a finished attempt as it is", () => {
    const finished = withChairRecoveryAttempt({
      attempt: { atIso: NOW, line: "done", outcome: "finished" },
      key: "app:7b6494b9",
      memory: readAll({ memory: NO_CHAIR_OUTAGE, readings: [DOWN, DOWN] }).memory,
    });
    expect(settleInterruptedAttempt({ memory: finished, nowIso: NOW })).toBe(finished);
  });
});

describe("decodeChairRecoveryMemory", () => {
  it("round-trips what the app saves", () => {
    const saved = readAll({ memory: NO_CHAIR_OUTAGE, readings: [DOWN, DOWN, NO_PIN] }).memory;
    expect(unwrap(decodeChairRecoveryMemory({ text: JSON.stringify(saved) }))).toEqual(saved);
    expect(unwrap(decodeChairRecoveryMemory({ text: JSON.stringify(NO_CHAIR_OUTAGE) }))).toEqual(NO_CHAIR_OUTAGE);
  });

  it("refuses a malformed file rather than reading it as no outage", () => {
    expect(unwrapErr(decodeChairRecoveryMemory({ text: "{" }))).toBe("the saved chair recovery is not JSON");
    expect(
      unwrapErr(decodeChairRecoveryMemory({ text: JSON.stringify({ attempts: [], streak: null, version: 2 }) })),
    ).toBe("the saved chair recovery is not a version this app writes");
    const badAttempt = { attempts: [{ key: "no-pin", outcome: "maybe" }], streak: null, version: 1 };
    const badStreak = { attempts: [], streak: { consecutiveDown: 0, key: "no-pin" }, version: 1 };
    const noAttempts = { streak: null, version: 1 };
    expect(unwrapErr(decodeChairRecoveryMemory({ text: JSON.stringify(badAttempt) }))).toBe(
      "the saved chair recovery is not the shape this app writes",
    );
    expect(unwrapErr(decodeChairRecoveryMemory({ text: JSON.stringify(badStreak) }))).toBe(
      "the saved chair recovery is not the shape this app writes",
    );
    expect(unwrapErr(decodeChairRecoveryMemory({ text: JSON.stringify(noAttempts) }))).toBe(
      "the saved chair recovery is not the shape this app writes",
    );
  });
});

describe("chairRecoveryTrayLines", () => {
  it("draws nothing while the chair is live and nothing was attempted", () => {
    expect(
      chairRecoveryTrayLines({ memory: NO_CHAIR_OUTAGE, paused: undefined, problem: undefined, reading: LIVE }),
    ).toEqual([]);
  });

  it("draws a down chair, the newest attempt and a pause", () => {
    const memory = withChairRecoveryAttempt({
      attempt: { atIso: NOW, line: "done", outcome: "finished" },
      key: "no-pin",
      memory: readAll({ memory: NO_CHAIR_OUTAGE, readings: [DOWN, DOWN] }).memory,
    });
    expect(chairRecoveryTrayLines({ memory, paused: "disk full", problem: undefined, reading: DOWN })).toEqual([
      "Supervisor down · the desktop app no longer runs the supervisor on app:7b6494b9",
      "Automatic recovery ran · done",
      "Automatic recovery paused, nothing started · disk full",
    ]);
  });

  it("draws a running attempt", () => {
    const memory = readAll({ memory: NO_CHAIR_OUTAGE, readings: [DOWN, DOWN] }).memory;
    expect(chairRecoveryTrayLines({ memory, paused: undefined, problem: undefined, reading: DOWN })).toEqual([
      "Supervisor down · the desktop app no longer runs the supervisor on app:7b6494b9",
      `Automatic recovery running · ${RESERVED_LINE}`,
    ]);
  });

  it("draws a failed read", () => {
    expect(
      chairRecoveryTrayLines({ memory: NO_CHAIR_OUTAGE, paused: undefined, problem: "timed out", reading: undefined }),
    ).toEqual(["Supervisor: could not be read · timed out"]);
  });
});
