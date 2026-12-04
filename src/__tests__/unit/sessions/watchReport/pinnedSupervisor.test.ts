/*
 * Which `session watch` row is the supervisor, read off the supervisor pin record for both kinds of chair: a cmux
 * workspace the record names, and an app session it names. The cmux inventory's own pinned-title check still marks a
 * chair the record never registered, so a hand-pinned workspace keeps reading as the supervisor.
 */
import { describe, expect, it } from "vitest";

import { bothHarnessRows, watchPinOf, withPinnedSupervisor } from "../../../../sessions/appWatchRows.js";
import type { SupervisorPinRecord } from "../../../../sessions/supervisorPin.js";
import type { SessionWatchRow } from "../../../../sessions/watchReport.js";
import { UNMAPPED_ROW } from "./harness.js";

const CHAIR_WORKSPACE = "6A75087E-6C77-4544-AB82-F1972F300B6F";
const SEAT_WORKSPACE = "C5742499-3259-42FD-B1A4-779464E5CC99";
const APP_ID = "0b7f3a52-8d1e-4c2a-9f6b-3e5d7c9a1b24";

/**
 * A mapped cmux row the inventory did not mark pinned.
 *
 * @returns the row
 */
function cmuxRow({ workspaceId }: { workspaceId: string }): SessionWatchRow {
  return { ...UNMAPPED_ROW, manager: false, mapped: true, workspaceId, workspaceRef: "workspace:1000050527" };
}

const CMUX_PIN: SupervisorPinRecord = {
  pinnedAtIso: "2026-12-04T06:33:00.000Z",
  session: { host: "claude-code", id: "1d309457-20ab-4d10-86ab-9eee66c3c8f8" },
  workspaceId: CHAIR_WORKSPACE,
  workspaceRef: "workspace:1000050527",
};

const APP_PIN: SupervisorPinRecord = {
  appSessionId: APP_ID,
  pinnedAtIso: "2026-12-04T06:33:00.000Z",
  session: { host: "claude-code", id: "9d4c1e27-3a8b-4f5e-b6d2-1c7a9e3f5b80" },
};

describe("withPinnedSupervisor", () => {
  it("marks the cmux workspace a cmux-held pin names, and no other", () => {
    const rows = withPinnedSupervisor({
      harness: "cmux",
      pin: CMUX_PIN,
      rows: [cmuxRow({ workspaceId: SEAT_WORKSPACE }), cmuxRow({ workspaceId: CHAIR_WORKSPACE })],
    });
    expect(rows.map((row) => [row.workspaceId, row.manager])).toEqual([
      [SEAT_WORKSPACE, false],
      [CHAIR_WORKSPACE, true],
    ]);
  });

  it("marks no cmux row when the pin is held by an app session", () => {
    const rows = withPinnedSupervisor({
      harness: "cmux",
      pin: APP_PIN,
      rows: [cmuxRow({ workspaceId: CHAIR_WORKSPACE })],
    });
    expect(rows.map((row) => row.manager)).toEqual([false]);
  });

  it("marks no cmux row whose workspace id spells the app pin's handle: the harness is said, not read off the id", () => {
    const rows = withPinnedSupervisor({
      harness: "cmux",
      pin: APP_PIN,
      rows: [cmuxRow({ workspaceId: `app:${APP_ID}` })],
    });
    expect(rows.map((row) => row.manager)).toEqual([false]);
  });

  it("marks the app row an app-held pin names", () => {
    const rows = withPinnedSupervisor({
      harness: "app",
      pin: APP_PIN,
      rows: [cmuxRow({ workspaceId: `app:${APP_ID}` })],
    });
    expect(rows.map((row) => row.manager)).toEqual([true]);
  });

  it("marks no app row when the pin is held by a cmux workspace whose id the app row shares", () => {
    const rows = withPinnedSupervisor({
      harness: "app",
      pin: CMUX_PIN,
      rows: [cmuxRow({ workspaceId: CHAIR_WORKSPACE })],
    });
    expect(rows.map((row) => row.manager)).toEqual([false]);
  });

  it("keeps a row the cmux inventory already marked pinned, with no pin recorded", () => {
    const handPinned: SessionWatchRow = { ...cmuxRow({ workspaceId: CHAIR_WORKSPACE }), manager: true };
    const rows = withPinnedSupervisor({ harness: "cmux", pin: undefined, rows: [handPinned] });
    expect(rows.map((row) => row.manager)).toEqual([true]);
  });

  it("leaves an unmapped row's manager unread even when the pin names it: the workspace is no longer there", () => {
    const rows = withPinnedSupervisor({
      harness: "cmux",
      pin: CMUX_PIN,
      rows: [{ ...UNMAPPED_ROW, workspaceId: CHAIR_WORKSPACE }],
    });
    expect(rows.map((row) => row.manager)).toEqual([undefined]);
  });
});

describe("watchPinOf", () => {
  it("uses a readable pin record and says nothing", () => {
    expect(watchPinOf({ disposition: { kind: "pin", record: CMUX_PIN } })).toEqual({ diagnostics: [], pin: CMUX_PIN });
  });

  it("reads an absent pin as no record and no failure", () => {
    expect(watchPinOf({ disposition: { kind: "absent" } })).toEqual({ diagnostics: [], pin: undefined });
  });

  it("says why a pin file it could not trust marks no row", () => {
    expect(
      watchPinOf({
        disposition: { kind: "unreadable", named: [], why: "the supervisor pin does not parse as one record shape" },
      }),
    ).toEqual({
      diagnostics: [
        "the supervisor pin does not parse as one record shape, so which seat is the supervisor is read only off a pinned cmux title",
      ],
      pin: undefined,
    });
  });
});

describe("bothHarnessRows", () => {
  it("marks today's cmux chair off the pin beside an app seat, in the one watch order", () => {
    const appSeat: SessionWatchRow = {
      ...cmuxRow({ workspaceId: `app:${APP_ID}` }),
      quietMinutes: 0,
      signal: "working",
      workspaceRef: `app:${APP_ID}`,
    };
    const chair: SessionWatchRow = { ...cmuxRow({ workspaceId: CHAIR_WORKSPACE }), signal: "working" };
    const rows = bothHarnessRows({ appRows: [appSeat], cmuxRows: [chair], pin: CMUX_PIN });
    expect(rows.map((row) => [row.workspaceId, row.manager])).toEqual([
      [CHAIR_WORKSPACE, true],
      [`app:${APP_ID}`, false],
    ]);
  });

  it("leaves a cmux row spelling the app pin's handle unmarked beside the app chair the pin names", () => {
    const appChair: SessionWatchRow = {
      ...cmuxRow({ workspaceId: `app:${APP_ID}` }),
      manager: true,
      signal: "working",
    };
    const lookalike: SessionWatchRow = { ...cmuxRow({ workspaceId: `app:${APP_ID}` }), signal: "idle" };
    const rows = bothHarnessRows({ appRows: [appChair], cmuxRows: [lookalike], pin: APP_PIN });
    expect(rows.map((row) => [row.signal, row.manager])).toEqual([
      ["idle", false],
      ["working", true],
    ]);
  });
});
