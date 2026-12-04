/**
 * `session watch`'s app-seat read over a real ledger in a throwaway home and a scripted app: an open app row the app
 * lists becomes a seat, an app that is not listening is said in words, and a ledger line that does not read is named
 * rather than hiding every seat.
 */
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAppSessionWatchRows } from "../../../../../cli/commands/session/watchAppSeats.js";
import { err, ok } from "../../../../../lib/result.js";
import type { AppSessionSnapshot } from "../../../../../sessionHarness/appProtocol.js";
import type { AppTransport } from "../../../../../sessionHarness/appSocketTransport.js";
import type { AppSessionPicture } from "../../../../../sessionHarness/pictureWire.js";
import { appendSessionEvent, sessionLogPath } from "../../../../../sessions/sessionStore.js";

const APP_ID = "0b7f3a52-8d1e-4c2a-9f6b-3e5d7c9a1b24";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "watch-app-seats-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Seed one open app row, as the app harness records a spawn. */
function seedAppRow(): void {
  appendSessionEvent({
    event: {
      branch: "acme-fix",
      cwd: "/wt/acme-fix",
      harness: "app",
      kind: "spawned",
      sessionId: APP_ID,
      sessionKey: "acme-fix",
      slug: "acme-fix",
      surfaceRef: `app:${APP_ID}`,
      tsIso: "2026-12-02T01:00:00.000Z",
      workspaceRef: `app:${APP_ID}`,
    },
    home,
  });
}

const RUNNING: AppSessionSnapshot = {
  directory: "/wt/acme-fix",
  handle: `app:${APP_ID}`,
  ledgerKey: "acme-fix",
  openedAtIso: "2026-12-02T01:00:02.000Z",
  sessionId: APP_ID,
  state: "running",
  title: "Fix the ABC-1 retry loop",
  vendor: "claude",
};

/** The instant every report here is judged at, and the default idle window `session watch` runs with. */
const NOW_MS = Date.parse("2026-12-02T01:30:00.000Z");
const IDLE_AFTER_MS = 10 * 60_000;

/** A clock that does not move, so the list spends none of the one wait on the app. */
const STOPPED_CLOCK = (): number => 0;

/**
 * A clock that reads each instant in turn, the last one again once they run out.
 *
 * @returns the clock
 */
function clockReading({ instants }: { instants: readonly number[] }): () => number {
  let read = 0;
  return () => {
    const instant = instants[Math.min(read, instants.length - 1)]!;
    read += 1;
    return instant;
  };
}

/** A picture of the seat: two edits and a read seen, the last at 01:28, nothing in flight. */
function picture({ handle }: { handle: string }): AppSessionPicture {
  return {
    facts: {
      countsByKind: {
        delegate: 0,
        delete: 0,
        edit: 2,
        execute: 0,
        fetch: 0,
        move: 0,
        other: 0,
        read: 1,
        search: 0,
        switch_mode: 0,
        think: 0,
      },
      droppedActivityEvents: 0,
      firstActivityAtIso: "2026-12-02T01:05:00.000Z",
      inFlight: [],
      lastActivityAtIso: "2026-12-02T01:28:00.000Z",
      lastCompleted: [],
    },
    readAtIso: "2026-12-02T01:30:00.000Z",
    session: { handle, sessionId: APP_ID, state: "idle", title: "Fix the ABC-1 retry loop", vendor: "claude" },
  };
}

/** An app answering every list with these sessions, and every picture read with the seat's picture. */
function listing({ sessions }: { sessions: readonly AppSessionSnapshot[] }): AppTransport {
  return async ({ request }) =>
    request.kind === "picture.read"
      ? ok({ kind: "picture", picture: picture({ handle: request.handle }) })
      : ok({ kind: "sessions", sessions: [...sessions] });
}

describe("readAppSessionWatchRows", () => {
  it("draws the open app row the app lists as a working seat with the app's title and its picture's counts", async () => {
    seedAppRow();
    const report = await readAppSessionWatchRows({
      clockMs: STOPPED_CLOCK,
      home,
      idleAfterMs: IDLE_AFTER_MS,
      nowMs: NOW_MS,
      pin: undefined,
      transport: listing({ sessions: [RUNNING] }),
    });
    expect(report.diagnostics).toEqual([]);
    expect(report.rows.map((row) => [row.workspaceId, row.signal, row.title, row.toolCalls, row.quietMinutes])).toEqual(
      [[`app:${APP_ID}`, "working", "Fix the ABC-1 retry loop", 3, 2]],
    );
  });

  it("reads an idle-state seat whose last call came inside the idle window as working", async () => {
    seedAppRow();
    const report = await readAppSessionWatchRows({
      clockMs: STOPPED_CLOCK,
      home,
      idleAfterMs: IDLE_AFTER_MS,
      nowMs: NOW_MS,
      pin: undefined,
      transport: listing({ sessions: [{ ...RUNNING, state: "idle" }] }),
    });
    expect(report.rows.map((row) => [row.signal, row.lastEventName])).toEqual([
      ["working", "desktop app state: idle, a tool call within the idle window"],
    ]);
  });

  it("keeps the app's state and says the picture was not read in codes alone when the picture read fails", async () => {
    seedAppRow();
    const leaky = "acme_tool failed on /wt/acme-fix/secret.txt";
    const transport: AppTransport = async ({ request }) =>
      request.kind === "picture.read"
        ? err({ code: "BAD_REQUEST", kind: "refused", message: leaky })
        : ok({ kind: "sessions", sessions: [{ ...RUNNING, state: "idle" }] });
    const report = await readAppSessionWatchRows({
      clockMs: STOPPED_CLOCK,
      home,
      idleAfterMs: IDLE_AFTER_MS,
      nowMs: NOW_MS,
      pin: undefined,
      transport,
    });
    expect(report.rows.map((row) => [row.signal, row.toolCallsMeasured, row.activityMeasured])).toEqual([
      ["idle", false, false],
    ]);
    expect(report.diagnostics).toEqual([
      `the desktop app's picture of app:${APP_ID} could not be read (HARNESS_OPERATION_FAILED, cause BAD_REQUEST), so its signal is the app's state alone and its tool calls and quiet time are not read`,
    ]);
    expect(JSON.stringify(report)).not.toContain("acme_tool");
  });

  it("gives each picture read only what the list left of the one wait on the app", async () => {
    seedAppRow();
    const pictureWaits: number[] = [];
    const transport: AppTransport = async ({ request, timeoutMs }) => {
      if (request.kind !== "picture.read") {
        return ok({ kind: "sessions", sessions: [RUNNING] });
      }
      pictureWaits.push(timeoutMs);
      return ok({ kind: "picture", picture: picture({ handle: request.handle }) });
    };
    await readAppSessionWatchRows({
      clockMs: clockReading({ instants: [1_000, 10_900] }),
      home,
      idleAfterMs: IDLE_AFTER_MS,
      nowMs: NOW_MS,
      pin: undefined,
      transport,
    });
    expect(pictureWaits).toEqual([100]);
  });

  it("asks for no picture when the list spent the whole wait, and says so", async () => {
    seedAppRow();
    const asked: string[] = [];
    const transport: AppTransport = async ({ request }) => {
      asked.push(request.kind);
      return ok({ kind: "sessions", sessions: [{ ...RUNNING, state: "idle" }] });
    };
    const report = await readAppSessionWatchRows({
      clockMs: clockReading({ instants: [1_000, 11_000] }),
      home,
      idleAfterMs: IDLE_AFTER_MS,
      nowMs: NOW_MS,
      pin: undefined,
      transport,
    });
    expect(asked).toEqual(["list"]);
    expect(report.rows.map((row) => row.signal)).toEqual(["idle"]);
    expect(report.diagnostics).toEqual([
      `the desktop app's picture of app:${APP_ID} could not be read (the app's list used the whole wait, so no picture was asked for), so its signal is the app's state alone and its tool calls and quiet time are not read`,
    ]);
  });

  it("says the app could not be read rather than reporting no app seats", async () => {
    seedAppRow();
    const transport: AppTransport = async () =>
      err({ causeCode: "ENOENT", kind: "unreachable", message: "no app is listening on its socket" });
    const report = await readAppSessionWatchRows({
      clockMs: STOPPED_CLOCK,
      home,
      idleAfterMs: IDLE_AFTER_MS,
      nowMs: NOW_MS,
      pin: undefined,
      transport,
    });
    expect(report.rows).toEqual([]);
    expect(report.diagnostics.length).toBe(1);
    expect(report.diagnostics[0]).toContain(
      "so the 1 app seat the session ledger holds open is not in this report — not zero of them",
    );
  });

  it("says a failed list in codes alone, never the socket path its message carries", async () => {
    seedAppRow();
    const socketPath = "/Users/acme/.slopweaver/run/app.sock";
    const transport: AppTransport = async () =>
      err({ causeCode: "ENOENT", kind: "unreachable", message: `no app is listening on ${socketPath}` });
    const report = await readAppSessionWatchRows({
      clockMs: STOPPED_CLOCK,
      home,
      idleAfterMs: IDLE_AFTER_MS,
      nowMs: NOW_MS,
      pin: undefined,
      transport,
    });
    expect(report.diagnostics).toEqual([
      "the desktop app could not be read (HARNESS_UNAVAILABLE, cause ENOENT), so the 1 app seat the session ledger holds open is not in this report — not zero of them",
    ]);
    expect(JSON.stringify(report)).not.toContain(socketPath);
  });

  it("says the app could not be read when the ledger holds no app seat open", async () => {
    const transport: AppTransport = async () =>
      err({ causeCode: "ENOENT", kind: "unreachable", message: "no app is listening on its socket" });
    const report = await readAppSessionWatchRows({
      clockMs: STOPPED_CLOCK,
      home,
      idleAfterMs: IDLE_AFTER_MS,
      nowMs: NOW_MS,
      pin: undefined,
      transport,
    });
    expect(report).toEqual({
      diagnostics: [
        "the desktop app could not be read (HARNESS_UNAVAILABLE, cause ENOENT); the session ledger holds no app seat open",
      ],
      rows: [],
    });
  });

  it("names a ledger line that does not read and still draws the seats the rest name", async () => {
    seedAppRow();
    appendFileSync(sessionLogPath({ home }), "{not json\n");
    const report = await readAppSessionWatchRows({
      clockMs: STOPPED_CLOCK,
      home,
      idleAfterMs: IDLE_AFTER_MS,
      nowMs: NOW_MS,
      pin: undefined,
      transport: listing({ sessions: [RUNNING] }),
    });
    expect(report.rows.map((row) => row.workspaceId)).toEqual([`app:${APP_ID}`]);
    expect(report.diagnostics).toEqual([
      "the session ledger has 1 line(s) that do not read (line 2), so an app seat one of them opened or closed may be missing or wrongly kept here",
    ]);
  });

  it("reads an absent ledger as no app seats, with nothing to say when the app lists none", async () => {
    const report = await readAppSessionWatchRows({
      clockMs: STOPPED_CLOCK,
      home,
      idleAfterMs: IDLE_AFTER_MS,
      nowMs: NOW_MS,
      pin: undefined,
      transport: listing({ sessions: [] }),
    });
    expect(report).toEqual({ diagnostics: [], rows: [] });
  });
});
