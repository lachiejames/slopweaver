/*
 * The desktop app's quit, recorded and read back: the one `app-quit` ledger event the app writes as it quits, decoded
 * strictly; the fold marking each open row it ended (and a later resume or close clearing the mark); `session watch`
 * drawing each such seat as `app-ended` rather than a sentence saying the app no longer lists it; and `desktop
 * update` reading the count back under its update id.
 */
import { describe, expect, it } from "vitest";

import {
  decodeUpdateOutcome,
  desktopUpdateArgs,
  endedSessionsLine,
  endedSessionsOf,
} from "../../../desktop/updateOutcome.js";
import { appEndedRow } from "../../../sessions/appEndedRow.js";
import { appSessionWatchRows } from "../../../sessions/appWatchRows.js";
import { foldSessions, parseSessionLog, type SessionEvent, sessionEventLine } from "../../../sessions/session.js";
import { appQuitEventOf } from "../../../sessions/sessionEventDecode.js";
import { renderSessionWatchRow } from "../../../sessions/watchReport.js";

const APP_ID = "0b7f3a52-8d1e-4c2a-9f6b-3e5d7c9a1b24";
const OTHER_APP_ID = "5c2e9d18-4b7a-4f3e-8a1c-6d9b2e4f7a30";
const QUIT_ISO = "2026-12-04T10:00:00.000Z";
const UPDATE_ID = "2026-12-04t09-58-00-000z-1a2b3c4d";

/** The `spawned` event `cmux spawn --harness app` writes for one seat. */
function spawned({ sessionId }: { sessionId: string }): SessionEvent {
  return {
    branch: "acme-fix",
    cwd: "/repo/.claude/worktrees.noindex/acme-fix",
    harness: "app",
    kind: "spawned",
    sessionId,
    sessionKey: `key-${sessionId}`,
    slug: `acme-fix-${sessionId.slice(0, 4)}`,
    surfaceRef: `app:${sessionId}`,
    tsIso: "2026-12-04T09:00:00.000Z",
    workspaceRef: `app:${sessionId}`,
  };
}

/** The app's quit for an update, ending the named sessions. */
function updateQuit({ sessionIds }: { sessionIds: readonly string[] }): SessionEvent {
  return {
    kind: "app-quit",
    reason: "update",
    sessions: sessionIds.map((sessionId) => ({ sessionId, sessionKey: `key-${sessionId}` })),
    tsIso: QUIT_ISO,
    updateId: UPDATE_ID,
  };
}

describe("appQuitEventOf", () => {
  it("reads an update quit naming its sessions, and round-trips through the ledger's own line", () => {
    const event = updateQuit({ sessionIds: [APP_ID] });
    const parsed = parseSessionLog({ text: `${sessionEventLine({ event })}\n` });
    expect(parsed.unreadable).toEqual([]);
    expect(parsed.events).toEqual([event]);
  });

  it("refuses an update with no id, an id on a plain quit, an unknown reason, a stray key and a bad session", () => {
    const base = { kind: "app-quit", reason: "quit", sessions: [], tsIso: QUIT_ISO };
    expect(appQuitEventOf({ parsed: { ...base, reason: "update" } })).toBe(undefined);
    expect(appQuitEventOf({ parsed: { ...base, updateId: UPDATE_ID } })).toBe(undefined);
    expect(appQuitEventOf({ parsed: { ...base, reason: "crash" } })).toBe(undefined);
    expect(appQuitEventOf({ parsed: { ...base, extra: 1 } })).toBe(undefined);
    expect(appQuitEventOf({ parsed: { ...base, sessions: [{ sessionId: APP_ID }] } })).toBe(undefined);
    expect(appQuitEventOf({ parsed: { ...base, tsIso: "yesterday" } })).toBe(undefined);
    expect(appQuitEventOf({ parsed: base })).toEqual(base);
  });

  it("reads an update's count of sessions in other homes, and refuses one on a plain quit, at zero or fractional", () => {
    const update = {
      elsewhere: 2,
      kind: "app-quit",
      reason: "update",
      sessions: [],
      tsIso: QUIT_ISO,
      updateId: UPDATE_ID,
    };
    expect(appQuitEventOf({ parsed: update })).toEqual(update);
    const quit = { kind: "app-quit", reason: "quit", sessions: [], tsIso: QUIT_ISO };
    expect(appQuitEventOf({ parsed: { ...quit, elsewhere: 2 } })).toBe(undefined);
    expect(appQuitEventOf({ parsed: { ...update, elsewhere: 0 } })).toBe(undefined);
    expect(appQuitEventOf({ parsed: { ...update, elsewhere: 1.5 } })).toBe(undefined);
    expect(appQuitEventOf({ parsed: { ...update, elsewhere: "2" } })).toBe(undefined);
  });
});

describe("foldSessions over an app quit", () => {
  it("marks each open row the quit ended, keeps it open, and leaves a row it did not name alone", () => {
    const rows = foldSessions({
      events: [
        spawned({ sessionId: APP_ID }),
        spawned({ sessionId: OTHER_APP_ID }),
        updateQuit({ sessionIds: [APP_ID] }),
      ],
    });
    const ended = rows.find((row) => row.sessionKey === `key-${APP_ID}`)!;
    expect(ended.status).toBe("open");
    expect(ended.appQuit).toEqual({ atIso: QUIT_ISO, reason: "update", updateId: UPDATE_ID });
    expect(ended.lastEventIso).toBe(QUIT_ISO);
    expect(rows.find((row) => row.sessionKey === `key-${OTHER_APP_ID}`)!.appQuit).toBe(undefined);
  });

  it("does not mark a row whose session id is not the one the quit names", () => {
    const quit: SessionEvent = {
      kind: "app-quit",
      reason: "quit",
      sessions: [{ sessionId: OTHER_APP_ID, sessionKey: `key-${APP_ID}` }],
      tsIso: QUIT_ISO,
    };
    const rows = foldSessions({ events: [spawned({ sessionId: APP_ID }), quit] });
    expect(rows[0]!.appQuit).toBe(undefined);
  });

  it("clears the mark on a later resume of the same row", () => {
    const resumed: SessionEvent = {
      kind: "resumed",
      sessionId: APP_ID,
      sessionKey: `key-${APP_ID}`,
      tsIso: "2026-12-04T10:05:00.000Z",
    };
    const rows = foldSessions({
      events: [spawned({ sessionId: APP_ID }), updateQuit({ sessionIds: [APP_ID] }), resumed],
    });
    expect(rows[0]!.appQuit).toBe(undefined);
    expect(rows[0]!.status).toBe("open");
  });
});

describe("appEndedRow", () => {
  const handle = `app:${APP_ID}`;

  it("draws the handle's row from its last ledger row's quit mark, its slug, folder and spawn instant", () => {
    const ledgerRows = foldSessions({ events: [spawned({ sessionId: APP_ID }), updateQuit({ sessionIds: [APP_ID] })] });
    const row = appEndedRow({ handle, ledgerRows })!;
    expect([row.signal, row.title, row.cwd, row.openedAtIso, row.lastEventName]).toEqual([
      "app-ended",
      "acme-fix-0b7f",
      "/repo/.claude/worktrees.noindex/acme-fix",
      "2026-12-04T09:00:00.000Z",
      "desktop app update",
    ]);
    expect(row.appQuit).toEqual({ atIso: QUIT_ISO, reason: "update", updateId: UPDATE_ID });
  });

  it("draws nothing for no rows, or rows the quit did not mark", () => {
    expect(appEndedRow({ handle, ledgerRows: [] })).toBe(undefined);
    const unmarked = foldSessions({ events: [spawned({ sessionId: APP_ID })] });
    expect(appEndedRow({ handle, ledgerRows: unmarked })).toBe(undefined);
  });
});

describe("appSessionWatchRows after an app quit", () => {
  const ledger = foldSessions({
    events: [
      spawned({ sessionId: APP_ID }),
      spawned({ sessionId: OTHER_APP_ID }),
      updateQuit({ sessionIds: [APP_ID] }),
    ],
  });

  it("draws a seat the quit ended as app-ended, and one it did not name as the diagnostic it always was", () => {
    const report = appSessionWatchRows({ appSeats: { kind: "read", snapshots: [] }, ledger, pin: undefined });
    expect(report.rows.map((row) => [row.workspaceId, row.signal])).toEqual([[`app:${APP_ID}`, "app-ended"]]);
    expect(report.rows[0]!.appQuit).toEqual({ atIso: QUIT_ISO, reason: "update", updateId: UPDATE_ID });
    expect(report.diagnostics).toEqual([
      `the session ledger holds app:${OTHER_APP_ID} open but the desktop app does not list it, so it is left out of the seats`,
    ]);
  });

  it("still draws the ended seat when the app cannot be read, and counts only the others as unread", () => {
    const report = appSessionWatchRows({ appSeats: { kind: "unreachable", why: "no socket" }, ledger, pin: undefined });
    expect(report.rows.map((row) => row.signal)).toEqual(["app-ended"]);
    expect(report.diagnostics).toEqual([
      "the desktop app could not be read (no socket), so the 1 app seat the session ledger holds open is not in this report — not zero of them",
    ]);
  });

  it("draws one app-ended row for a handle two duplicate spawn rows hold, both marked by the quit", () => {
    const duplicated = foldSessions({
      events: [spawned({ sessionId: APP_ID }), spawned({ sessionId: APP_ID }), updateQuit({ sessionIds: [APP_ID] })],
    });
    for (const appSeats of [
      { kind: "read", snapshots: [] },
      { kind: "unreachable", why: "no socket" },
    ] as const) {
      const report = appSessionWatchRows({ appSeats, ledger: duplicated, pin: undefined });
      expect(report.rows.map((row) => [row.workspaceId, row.signal])).toEqual([[`app:${APP_ID}`, "app-ended"]]);
    }
  });

  it("keeps the diagnostic for a handle whose later spawn row the quit did not mark", () => {
    const respawned = foldSessions({
      events: [spawned({ sessionId: APP_ID }), updateQuit({ sessionIds: [APP_ID] }), spawned({ sessionId: APP_ID })],
    });
    const report = appSessionWatchRows({
      appSeats: { kind: "read", snapshots: [] },
      ledger: respawned,
      pin: undefined,
    });
    expect(report.rows).toEqual([]);
    expect(report.diagnostics).toEqual([
      `the session ledger holds app:${APP_ID} open but the desktop app does not list it, so it is left out of the seats`,
    ]);
  });

  it("renders the row with why and when the app quit, and the verb that respawns it", () => {
    const report = appSessionWatchRows({ appSeats: { kind: "read", snapshots: [] }, ledger, pin: undefined });
    expect(renderSessionWatchRow({ row: report.rows[0]! })).toBe(
      `app-ended\tacme-fix-0b7f\tended when the desktop app quit for an update at ${QUIT_ISO}; run slopweaver fleet resume\ttool calls not read`,
    );
  });
});

describe("desktop update's ended-session count", () => {
  it("reads the count off the quit under this update's id, and none for another update", () => {
    const events = [spawned({ sessionId: APP_ID }), updateQuit({ sessionIds: [APP_ID, OTHER_APP_ID] })];
    expect(endedSessionsOf({ events, updateId: UPDATE_ID })).toBe(2);
    expect(endedSessionsOf({ events, updateId: "another-update" })).toBe(undefined);
  });

  it("adds the sessions the same quit ended in another ledger home, which this home's event counts", () => {
    const quit: SessionEvent = {
      elsewhere: 1,
      kind: "app-quit",
      reason: "update",
      sessions: [],
      tsIso: QUIT_ISO,
      updateId: UPDATE_ID,
    };
    expect(endedSessionsOf({ events: [quit], updateId: UPDATE_ID })).toBe(1);
  });

  it("says a missing record is not known, never zero", () => {
    expect(endedSessionsLine({ endedSessions: undefined })).toBe(
      "sessions: the app wrote no quit record for this update, so how many hosted sessions it ended is not known",
    );
    expect(endedSessionsLine({ endedSessions: 0 })).toBe("sessions: 0 hosted session(s) ended by this update's quit");
  });

  it("takes the app's update id, and refuses one that is not the app's shape", () => {
    expect(desktopUpdateArgs({ args: ["--update-id", UPDATE_ID] })!.updateId).toBe(UPDATE_ID);
    expect(desktopUpdateArgs({ args: ["--update-id", "Not An Id"] })).toBe(undefined);
  });

  it("round-trips the count on the outcome record, and refuses a count that is not a whole number", () => {
    const record = {
      endedSessions: 11,
      finishedIso: QUIT_ISO,
      kind: "updated",
      logPath: undefined,
      sha: "461e873ed0f301ebbd167766265eea51f8db26be",
      startedIso: QUIT_ISO,
    };
    expect(decodeUpdateOutcome({ value: record })).toEqual(record);
    expect(decodeUpdateOutcome({ value: { ...record, endedSessions: -1 } })).toBe(undefined);
  });
});
