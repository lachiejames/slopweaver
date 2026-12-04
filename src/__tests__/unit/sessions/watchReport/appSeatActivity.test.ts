/*
 * An app seat's row read against its picture: the app's `state` moves only on a turn the app itself submitted, so a
 * seat woken any other way reads `idle` while it runs. A call in flight, or one within the idle window, reads it
 * `working`; a stale one leaves it idle; a picture that cannot be read keeps the state and says so. Only three facts
 * are taken from a picture — a call in flight, the last call's instant, the call count.
 */
import { describe, expect, it } from "vitest";
import { err } from "../../../../lib/result.js";
import { SessionHarnessErrors } from "../../../../sessionHarness/errors.js";
import type { AppSessionPicture, AppToolFact } from "../../../../sessionHarness/pictureWire.js";
import {
  type AppSeatActivity,
  appSeatActivityFromRead,
  appSeatActivityOf,
  withAppSeatActivity,
} from "../../../../sessions/appSeatActivity.js";
import type { SessionWatchRow } from "../../../../sessions/watchReport.js";

const APP_ID = "0b7f3a52-8d1e-4c2a-9f6b-3e5d7c9a1b24";
const HANDLE = `app:${APP_ID}`;
const NOW_MS = Date.parse("2026-08-23T01:00:00.000Z");
const IDLE_AFTER_MS = 10 * 60_000;

/** A joined seat the app's state reads idle, before its picture is read. */
const IDLE_SEAT: SessionWatchRow = {
  activityMeasured: false,
  attentionKind: undefined,
  cwd: "/repo/.claude/worktrees.noindex/acme-fix",
  host: "claude",
  lastActivityAtIso: undefined,
  lastEventName: "desktop app state: idle",
  manager: false,
  mapped: true,
  openedAtIso: "2026-08-23T00:10:05.000Z",
  quietMinutes: 0,
  sessionId: undefined,
  sessionTitle: undefined,
  signal: "idle",
  title: "Fix the ABC-1 retry loop",
  toolCalls: 0,
  toolCallsMeasured: false,
  workspaceId: HANDLE,
  workspaceRef: HANDLE,
};

/**
 * The seat read against one activity.
 *
 * @returns the report for that one seat
 */
function readWith({ activity }: { activity: AppSeatActivity }): ReturnType<typeof withAppSeatActivity> {
  return withAppSeatActivity({
    activity: new Map([[HANDLE, activity]]),
    idleAfterMs: IDLE_AFTER_MS,
    nowMs: NOW_MS,
    rows: [IDLE_SEAT],
  });
}

describe("withAppSeatActivity", () => {
  it("reads an idle-state seat with a call in flight as working, its count and quiet time read", () => {
    const report = readWith({
      activity: { inFlight: true, kind: "read", lastActivityAtIso: "2026-08-23T00:30:00.000Z", toolCalls: 7 },
    });
    expect(report.diagnostics).toEqual([]);
    expect(
      report.rows.map((row) => [row.signal, row.lastEventName, row.toolCalls, row.toolCallsMeasured, row.quietMinutes]),
    ).toEqual([["working", "desktop app state: idle, a tool call in flight", 7, true, 30]]);
  });

  it("reads an idle-state seat whose last call came inside the idle window as working", () => {
    const report = readWith({
      activity: { inFlight: false, kind: "read", lastActivityAtIso: "2026-08-23T00:55:30.000Z", toolCalls: 3 },
    });
    expect(
      report.rows.map((row) => [row.signal, row.activityMeasured, row.lastActivityAtIso, row.quietMinutes]),
    ).toEqual([["working", true, "2026-08-23T00:55:30.000Z", 4]]);
  });

  it("leaves an idle-state seat whose last call is past the idle window idle", () => {
    const report = readWith({
      activity: { inFlight: false, kind: "read", lastActivityAtIso: "2026-08-23T00:50:00.000Z", toolCalls: 3 },
    });
    expect(report.rows.map((row) => [row.signal, row.lastEventName, row.quietMinutes])).toEqual([
      ["idle", "desktop app state: idle", 10],
    ]);
  });

  it("keeps a seat the app's state reads running as working with no call seen yet, its quiet time not read", () => {
    const report = withAppSeatActivity({
      activity: new Map([[HANDLE, { inFlight: false, kind: "read", lastActivityAtIso: undefined, toolCalls: 0 }]]),
      idleAfterMs: IDLE_AFTER_MS,
      nowMs: NOW_MS,
      rows: [{ ...IDLE_SEAT, lastEventName: "desktop app state: running", signal: "working" }],
    });
    expect(report.rows.map((row) => [row.signal, row.toolCallsMeasured, row.activityMeasured])).toEqual([
      ["working", true, false],
    ]);
  });

  it("keeps the app's state and says so in words when the picture could not be read", () => {
    const report = readWith({ activity: { kind: "unread", why: "the desktop app did not answer within 10s" } });
    expect(report.rows).toEqual([IDLE_SEAT]);
    expect(report.diagnostics).toEqual([
      `the desktop app's picture of ${HANDLE} could not be read (the desktop app did not answer within 10s), so its signal is the app's state alone and its tool calls and quiet time are not read`,
    ]);
  });

  it("says a seat no picture was asked for is not read, rather than reading it quiet", () => {
    const report = withAppSeatActivity({
      activity: new Map(),
      idleAfterMs: IDLE_AFTER_MS,
      nowMs: NOW_MS,
      rows: [IDLE_SEAT],
    });
    expect(report.diagnostics).toEqual([
      `the desktop app's picture of ${HANDLE} could not be read (it was not asked for), so its signal is the app's state alone and its tool calls and quiet time are not read`,
    ]);
  });

  it("names a last-activity instant that names no instant and leaves the quiet time unread", () => {
    const report = readWith({ activity: { inFlight: false, kind: "read", lastActivityAtIso: "soon", toolCalls: 2 } });
    expect(report.rows.map((row) => [row.signal, row.activityMeasured, row.toolCalls])).toEqual([["idle", false, 2]]);
    expect(report.diagnostics).toEqual([
      `the desktop app gave ${HANDLE} a last-activity instant that names no instant, so its quiet time is not read`,
    ]);
  });
});

/** One call in flight, carrying a name the activity facts must never take. */
const IN_FLIGHT_CALL: AppToolFact = {
  lastObservedAtIso: "2026-08-23T00:59:00.000Z",
  name: "acme_tool",
  startedAtIso: "2026-08-23T00:59:00.000Z",
  status: "in_progress",
  toolCallId: `sha256:${"a".repeat(64)}`,
  toolKind: "execute",
};

/**
 * A picture of the seat with one call in flight and four seen.
 *
 * @returns the picture
 */
function picture({ handle }: { handle: string }): AppSessionPicture {
  return {
    facts: {
      countsByKind: {
        delegate: 0,
        delete: 0,
        edit: 1,
        execute: 2,
        fetch: 0,
        move: 0,
        other: 0,
        read: 1,
        search: 0,
        switch_mode: 0,
        think: 0,
      },
      droppedActivityEvents: 0,
      inFlight: [IN_FLIGHT_CALL],
      lastActivityAtIso: "2026-08-23T00:59:00.000Z",
      lastCompleted: [],
    },
    readAtIso: "2026-08-23T01:00:00.000Z",
    session: { handle, sessionId: APP_ID, state: "idle", title: "Fix the ABC-1 retry loop", vendor: "claude" },
  };
}

describe("appSeatActivityOf", () => {
  it("takes only whether a call is in flight, the last call's instant and the summed counts", () => {
    expect(appSeatActivityOf({ handle: HANDLE, picture: picture({ handle: HANDLE }) })).toEqual({
      inFlight: true,
      kind: "read",
      lastActivityAtIso: "2026-08-23T00:59:00.000Z",
      toolCalls: 4,
    });
  });

  it("refuses a picture of another session than the one asked for", () => {
    expect(appSeatActivityOf({ handle: HANDLE, picture: picture({ handle: "app:another" }) })).toEqual({
      kind: "unread",
      why: "the desktop app answered with the picture of another session",
    });
  });
});

/** A message carrying what a picture holds, which the unread words must never take. */
const LEAKY = "acme_tool failed on /wt/acme-fix/secret.txt";

describe("appSeatActivityFromRead", () => {
  it("reads a failed picture read as unread in codes alone", () => {
    const read = err(SessionHarnessErrors.sessionNotFound({ handle: HANDLE, message: LEAKY }));
    expect(appSeatActivityFromRead({ handle: HANDLE, read })).toEqual({ kind: "unread", why: "SESSION_NOT_FOUND" });
  });
});
