/*
 * `session watch`'s rows for the seats the desktop app hosts: each open `app:` session-ledger row joined by its
 * HANDLE to the app's own `list` snapshot, its signal read off the app's state rather than a transcript, and
 * everything the join could not establish said as a diagnostic rather than drawn as a quiet seat.
 */
import { describe, expect, it } from "vitest";

import type { AppSessionSnapshot } from "../../../../sessionHarness/appProtocol.js";
import { type AppSeatsRead, appSessionWatchRows } from "../../../../sessions/appWatchRows.js";
import type { SessionItem } from "../../../../sessions/session.js";
import type { SupervisorPinRecord } from "../../../../sessions/supervisorPin.js";

const APP_ID = "0b7f3a52-8d1e-4c2a-9f6b-3e5d7c9a1b24";
const OTHER_APP_ID = "5c2e9d18-4b7a-4f3e-8a1c-6d9b2e4f7a30";

/**
 * One open app ledger row, the shape `cmux spawn` on the app harness writes.
 *
 * @returns the row
 */
function ledgerRow({ sessionId, status = "open" }: { sessionId: string; status?: "open" | "closed" }): SessionItem {
  return {
    cwd: "/repo/.claude/worktrees.noindex/acme-fix",
    harness: "app",
    lastEventIso: "2026-08-23T00:10:00.000Z",
    sessionId,
    sessionKey: `key-${sessionId}`,
    slug: "acme-fix",
    spawnedIso: "2026-08-23T00:10:00.000Z",
    status,
    workspaceRef: `app:${sessionId}`,
  };
}

/**
 * One session as the app's `list` reports it.
 *
 * @returns the snapshot
 */
function snapshot({
  sessionId,
  state,
  vendor = "claude",
}: {
  sessionId: string;
  state: AppSessionSnapshot["state"];
  vendor?: AppSessionSnapshot["vendor"];
}): AppSessionSnapshot {
  return {
    directory: "/repo/.claude/worktrees.noindex/acme-fix",
    handle: `app:${sessionId}`,
    ledgerKey: `key-${sessionId}`,
    openedAtIso: "2026-08-23T00:10:05.000Z",
    sessionId,
    state,
    title: "Fix the ABC-1 retry loop",
    vendor,
  };
}

/** A read of the app that answered with these sessions. */
function listed({ sessions }: { sessions: readonly AppSessionSnapshot[] }): AppSeatsRead {
  return { kind: "read", snapshots: sessions };
}

describe("appSessionWatchRows", () => {
  it("draws a running app seat as working, under its handle, its vendor and its own title", () => {
    const report = appSessionWatchRows({
      appSeats: listed({ sessions: [snapshot({ sessionId: APP_ID, state: "running" })] }),
      ledger: [ledgerRow({ sessionId: APP_ID })],
      pin: undefined,
    });
    expect(report.diagnostics).toEqual([]);
    expect(report.rows.length).toBe(1);
    const row = report.rows[0]!;
    expect(row.signal).toBe("working");
    expect(row.workspaceId).toBe(`app:${APP_ID}`);
    expect(row.workspaceRef).toBe(`app:${APP_ID}`);
    expect(row.host).toBe("claude");
    expect(row.title).toBe("Fix the ABC-1 retry loop");
    expect(row.cwd).toBe("/repo/.claude/worktrees.noindex/acme-fix");
    expect(row.mapped).toBe(true);
    expect(row.manager).toBe(false);
    expect(row.openedAtIso).toBe("2026-08-23T00:10:05.000Z");
    expect(row.toolCallsMeasured).toBe(false);
    expect(row.activityMeasured).toBe(false);
    expect(row.sessionId).toBe(undefined);
    expect(row.lastEventName).toBe("desktop app state: running");
  });

  it("joins on the handle alone, never on the ledger row's own session id", () => {
    const row: SessionItem = { ...ledgerRow({ sessionId: APP_ID }), sessionId: "unrelated-transcript-id" };
    const report = appSessionWatchRows({
      appSeats: listed({ sessions: [snapshot({ sessionId: APP_ID, state: "running" })] }),
      ledger: [row],
      pin: undefined,
    });
    expect(report.diagnostics).toEqual([]);
    expect(report.rows.map((each) => each.workspaceId)).toEqual([`app:${APP_ID}`]);
  });

  it("counts a starting seat as working and an idle one as idle", () => {
    const report = appSessionWatchRows({
      appSeats: listed({
        sessions: [
          snapshot({ sessionId: APP_ID, state: "starting" }),
          snapshot({ sessionId: OTHER_APP_ID, state: "idle" }),
        ],
      }),
      ledger: [ledgerRow({ sessionId: APP_ID }), ledgerRow({ sessionId: OTHER_APP_ID })],
      pin: undefined,
    });
    expect(report.rows.map((row) => [row.workspaceId, row.signal])).toEqual([
      [`app:${OTHER_APP_ID}`, "idle"],
      [`app:${APP_ID}`, "working"],
    ]);
  });

  it("names a Codex-hosted app seat's host as codex, never claude", () => {
    const report = appSessionWatchRows({
      appSeats: listed({ sessions: [snapshot({ sessionId: APP_ID, state: "running", vendor: "codex" })] }),
      ledger: [ledgerRow({ sessionId: APP_ID })],
      pin: undefined,
    });
    expect(report.rows[0]!.host).toBe("codex");
  });

  it.each(["stopping", "closed", "failed"] as const)("leaves out a %s seat and says why", (state) => {
    const report = appSessionWatchRows({
      appSeats: listed({ sessions: [snapshot({ sessionId: APP_ID, state })] }),
      ledger: [ledgerRow({ sessionId: APP_ID })],
      pin: undefined,
    });
    expect(report.rows).toEqual([]);
    expect(report.diagnostics).toEqual([`app session app:${APP_ID} is ${state}, so it is left out of the seats`]);
  });

  it("leaves out a ledger-open seat the app does not list, and says so", () => {
    const report = appSessionWatchRows({
      appSeats: listed({ sessions: [] }),
      ledger: [ledgerRow({ sessionId: APP_ID })],
      pin: undefined,
    });
    expect(report.rows).toEqual([]);
    expect(report.diagnostics).toEqual([
      `the session ledger holds app:${APP_ID} open but the desktop app does not list it, so it is left out of the seats`,
    ]);
  });

  it("leaves out a live app session the ledger holds no open row for, and says so", () => {
    const report = appSessionWatchRows({
      appSeats: listed({ sessions: [snapshot({ sessionId: APP_ID, state: "running" })] }),
      ledger: [],
      pin: undefined,
    });
    expect(report.rows).toEqual([]);
    expect(report.diagnostics).toEqual([
      `the desktop app hosts app:${APP_ID}, which the session ledger holds no open row for, so it is left out of the seats`,
    ]);
  });

  it("leaves out a seat the app holds under another ledger key", () => {
    const report = appSessionWatchRows({
      appSeats: listed({
        sessions: [{ ...snapshot({ sessionId: APP_ID, state: "running" }), ledgerKey: "key-other" }],
      }),
      ledger: [ledgerRow({ sessionId: APP_ID })],
      pin: undefined,
    });
    expect(report.rows).toEqual([]);
    expect(report.diagnostics).toEqual([
      `the desktop app holds app:${APP_ID} under ledger key key-other, not the session ledger's key-${APP_ID}, so it is left out of the seats`,
    ]);
  });

  it("leaves out a handle two open ledger rows hold, rather than drawing one seat twice", () => {
    const report = appSessionWatchRows({
      appSeats: listed({ sessions: [snapshot({ sessionId: APP_ID, state: "running" })] }),
      ledger: [ledgerRow({ sessionId: APP_ID }), ledgerRow({ sessionId: APP_ID })],
      pin: undefined,
    });
    expect(report.rows).toEqual([]);
    expect(report.diagnostics).toEqual([
      `app:${APP_ID} is held by 2 open ledger rows and listed 1 times by the desktop app, so which seat it is cannot be said and it is left out of the seats`,
    ]);
  });

  it("never reads a closed ledger row or a cmux ledger row as an app seat", () => {
    const cmuxRow: SessionItem = { ...ledgerRow({ sessionId: OTHER_APP_ID }), harness: "cmux" };
    const report = appSessionWatchRows({
      appSeats: listed({
        sessions: [
          snapshot({ sessionId: APP_ID, state: "running" }),
          snapshot({ sessionId: OTHER_APP_ID, state: "running" }),
        ],
      }),
      ledger: [ledgerRow({ sessionId: APP_ID, status: "closed" }), cmuxRow],
      pin: undefined,
    });
    expect(report.rows).toEqual([]);
  });

  it("says in words when the desktop app could not be read, rather than reporting no app seats", () => {
    const report = appSessionWatchRows({
      appSeats: { kind: "unreachable", why: "no app is listening on its socket" },
      ledger: [ledgerRow({ sessionId: APP_ID })],
      pin: undefined,
    });
    expect(report.rows).toEqual([]);
    expect(report.diagnostics).toEqual([
      "the desktop app could not be read (no app is listening on its socket), so the 1 app seat the session ledger holds open is not in this report — not zero of them",
    ]);
  });

  it("marks the app seat an app-held pin names as the supervisor", () => {
    const pin: SupervisorPinRecord = {
      appSessionId: APP_ID,
      pinnedAtIso: "2026-08-23T00:11:00.000Z",
      session: { host: "claude-code", id: "9d4c1e27-3a8b-4f5e-b6d2-1c7a9e3f5b80" },
    };
    const report = appSessionWatchRows({
      appSeats: listed({
        sessions: [
          snapshot({ sessionId: APP_ID, state: "running" }),
          snapshot({ sessionId: OTHER_APP_ID, state: "running" }),
        ],
      }),
      ledger: [ledgerRow({ sessionId: APP_ID }), ledgerRow({ sessionId: OTHER_APP_ID })],
      pin,
    });
    expect(report.rows.map((row) => [row.workspaceId, row.manager])).toEqual([
      [`app:${APP_ID}`, true],
      [`app:${OTHER_APP_ID}`, false],
    ]);
  });

  it("carries the transcript a seat bound as transcriptId, display-only, and never as its session id", () => {
    const transcriptId = "a0000107-0000-4000-8000-0000000000c1";
    const report = appSessionWatchRows({
      appSeats: listed({
        sessions: [
          snapshot({ sessionId: APP_ID, state: "running" }),
          snapshot({ sessionId: OTHER_APP_ID, state: "idle" }),
        ],
      }),
      ledger: [
        { ...ledgerRow({ sessionId: APP_ID }), transcriptId, transcriptVendor: "claude" },
        ledgerRow({ sessionId: OTHER_APP_ID }),
      ],
      pin: undefined,
    });
    expect(report.diagnostics).toEqual([]);
    expect(report.rows.map((row) => [row.workspaceId, row.sessionId, row.transcriptId])).toEqual([
      [`app:${OTHER_APP_ID}`, undefined, undefined],
      [`app:${APP_ID}`, undefined, transcriptId],
    ]);
  });
});
