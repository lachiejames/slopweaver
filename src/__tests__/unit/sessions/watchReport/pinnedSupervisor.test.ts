/*
 * Which `session watch` row is the supervisor once both harnesses' rows meet. A cmux row arrives already marked by the
 * record's SESSION (`withSupervisorMarked`), so nothing here re-marks it by workspace. An app row carries no vendor
 * session id, so the `app:` session an app-held record locates is the mark it takes.
 */
import { describe, expect, it } from "vitest";

import { bothHarnessRows, watchPinOf, withPinnedSupervisor } from "../../../../sessions/appWatchRows.js";
import type { SupervisorPinRecord } from "../../../../sessions/supervisorPin.js";
import type { SessionWatchRow } from "../../../../sessions/watchReport.js";
import { UNMAPPED_ROW } from "./harness.js";

const CHAIR_WORKSPACE = "6A75087E-6C77-4544-AB82-F1972F300B6F";
const APP_ID = "0b7f3a52-8d1e-4c2a-9f6b-3e5d7c9a1b24";

/**
 * A mapped row not marked as the supervisor.
 *
 * @returns the row
 */
function row({ workspaceId }: { workspaceId: string }): SessionWatchRow {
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
  it("marks the app row an app-held pin names", () => {
    const rows = withPinnedSupervisor({ pin: APP_PIN, rows: [row({ workspaceId: `app:${APP_ID}` })] });
    expect(rows.map((marked) => marked.manager)).toEqual([true]);
  });

  it("marks no app row when the pin is held by a cmux workspace whose id the app row shares", () => {
    const rows = withPinnedSupervisor({ pin: CMUX_PIN, rows: [row({ workspaceId: CHAIR_WORKSPACE })] });
    expect(rows.map((marked) => marked.manager)).toEqual([false]);
  });

  it("marks no app row with no usable pin record", () => {
    const rows = withPinnedSupervisor({ pin: undefined, rows: [row({ workspaceId: `app:${APP_ID}` })] });
    expect(rows.map((marked) => marked.manager)).toEqual([false]);
  });

  it("marks only the app session the pin names, never a second app session beside it", () => {
    const other = `app:${APP_ID.replace(/4$/u, "5")}`;
    const rows = withPinnedSupervisor({
      pin: APP_PIN,
      rows: [row({ workspaceId: other }), row({ workspaceId: `app:${APP_ID}` })],
    });
    expect(rows.map((marked) => [marked.workspaceId, marked.manager])).toEqual([
      [other, false],
      [`app:${APP_ID}`, true],
    ]);
  });

  it("clears a mark an app row carried in, when the pin names another session", () => {
    const stale: SessionWatchRow = { ...row({ workspaceId: `app:${APP_ID}` }), manager: true };
    const rows = withPinnedSupervisor({ pin: CMUX_PIN, rows: [stale] });
    expect(rows.map((marked) => marked.manager)).toEqual([false]);
  });

  it("hands back the very row when its mark is already right", () => {
    const chair: SessionWatchRow = { ...row({ workspaceId: `app:${APP_ID}` }), manager: true };
    expect(withPinnedSupervisor({ pin: APP_PIN, rows: [chair] })[0]).toBe(chair);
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
      diagnostics: ["the supervisor pin does not parse as one record shape, so no seat is marked as the supervisor"],
      pin: undefined,
    });
  });
});

describe("bothHarnessRows", () => {
  it("keeps the cmux chair its session marked beside an app seat, in the one watch order", () => {
    const appSeat: SessionWatchRow = {
      ...row({ workspaceId: `app:${APP_ID}` }),
      quietMinutes: 0,
      signal: "working",
      workspaceRef: `app:${APP_ID}`,
    };
    const chair: SessionWatchRow = { ...row({ workspaceId: CHAIR_WORKSPACE }), manager: true, signal: "working" };
    const rows = bothHarnessRows({ appRows: [appSeat], cmuxRows: [chair] });
    expect(rows.map((merged) => [merged.workspaceId, merged.manager])).toEqual([
      [CHAIR_WORKSPACE, true],
      [`app:${APP_ID}`, false],
    ]);
  });

  it("never re-marks a cmux row in the chair's workspace that its session left unmarked", () => {
    const fresh: SessionWatchRow = { ...row({ workspaceId: CHAIR_WORKSPACE }), signal: "working" };
    const rows = bothHarnessRows({ appRows: [], cmuxRows: [fresh] });
    expect(rows.map((merged) => merged.manager)).toEqual([false]);
  });

  it("leaves a cmux row spelling the app pin's handle unmarked beside the app chair", () => {
    const appChair: SessionWatchRow = { ...row({ workspaceId: `app:${APP_ID}` }), manager: true, signal: "working" };
    const lookalike: SessionWatchRow = { ...row({ workspaceId: `app:${APP_ID}` }), signal: "idle" };
    const rows = bothHarnessRows({ appRows: [appChair], cmuxRows: [lookalike] });
    expect(rows.map((merged) => [merged.signal, merged.manager])).toEqual([
      ["idle", false],
      ["working", true],
    ]);
  });
});
