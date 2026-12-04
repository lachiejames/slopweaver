/**
 * `cmux pin` from inside an app-hosted session, over plain fakes: the supervisor-pin lock, the app's answer, the strict
 * record, a liveness read and a writer that records what it was asked to write. The app pin is RECORD-ONLY: its deps
 * carry no cmux seam at all, so no cmux flag — restored by a relaunch or set by hand — can block it or name a holder.
 * No socket, no cmux, no file.
 */
import { describe, expect, it } from "vitest";

import { type AppPinDeps, pinAppSession } from "../../../../../cli/commands/cmux/pinApp.js";
import { err, ok, type Result, unwrap, unwrapErr } from "../../../../../lib/result.js";
import type { AppHarnessResponse } from "../../../../../sessionHarness/appProtocol.js";
import type { AppSessionClaim } from "../../../../../sessionHarness/appSessionOrigin.js";
import type { AppTransport, AppTransportFailure } from "../../../../../sessionHarness/appSocketTransport.js";
import type { SessionRecord } from "../../../../../sessions/liveSessions.js";
import type { SupervisorPinDisposition } from "../../../../../sessions/supervisorPinStore.js";
import { recordedSessionLivenessOf, reRecordLine } from "../../../../../supervisor/reRecord.js";
import type { VisibleSupervisorSession } from "../../../../../supervisor/session.js";
import { fakePinLock, HELD_LOCK_MESSAGE } from "./pinLockFake.js";

const APP_ID = "a0000107-0000-4000-8000-0000000000a1";
const OTHER_APP_ID = "a0000107-0000-4000-8000-0000000000a2";
const CLAUDE_ID = "a0000107-0000-4000-8000-0000000000c1";
const CLAIM: AppSessionClaim = { appSessionId: APP_ID, session: { host: "claude-code", id: CLAUDE_ID } };
const FORMER: VisibleSupervisorSession = { host: "claude-code", id: "a0000107-0000-4000-8000-0000000000c2" };
const CODEX_FORMER: VisibleSupervisorSession = { host: "codex", id: "a0000107-0000-4000-8000-0000000000d1" };
const NOW = "2026-11-09T02:00:00.000Z";

const VOUCHED: AppHarnessResponse = {
  kind: "session-origin",
  session: {
    directory: "/work/acme",
    handle: `app:${APP_ID}`,
    ledgerKey: "abc-1",
    openedAtIso: "2026-11-09T01:00:00.000Z",
    sessionId: APP_ID,
    state: "idle",
    title: "abc-1",
    vendor: "claude",
  },
};

/** One registry record bound to its running process. */
function registry({ sessionId, pid }: { sessionId: string; pid: number }): SessionRecord {
  return {
    cwd: "/work/acme",
    entrypoint: "cli",
    kind: "interactive",
    name: "acme",
    pid,
    sessionId,
    startedAtMs: 0,
    status: "idle",
  };
}

/** A readable app record naming `session` at `appSessionId`. */
function appRecord({
  session,
  appSessionId,
}: {
  session: VisibleSupervisorSession;
  appSessionId: string;
}): SupervisorPinDisposition {
  return { kind: "pin", record: { appSessionId, pinnedAtIso: "2026-11-09T01:30:00.000Z", session } };
}

/** The fakes, with every record call kept so a case can say whether anything was written, and every effect journalled. */
function fakes({
  answer = ok(VOUCHED),
  disposition = { kind: "absent" },
  writes = true,
  held = false,
  live = ok([]),
}: {
  answer?: Result<AppHarnessResponse, AppTransportFailure>;
  disposition?: SupervisorPinDisposition;
  writes?: boolean;
  held?: boolean;
  live?: Result<readonly SessionRecord[], string>;
}): { deps: AppPinDeps; recorded: unknown[]; events: string[] } {
  const recorded: unknown[] = [];
  const events: string[] = [];
  const transport: AppTransport = async () => {
    events.push("origin");
    return answer;
  };
  return {
    deps: {
      holdPinLock: fakePinLock({ events, held }),
      nowIso: () => NOW,
      readDisposition: () => {
        events.push("record-read");
        return disposition;
      },
      record: (options) => {
        events.push("record-write");
        recorded.push(options);
        return writes ? ok(undefined) : err("the disk is full");
      },
      recordedSessionLiveness: ({ session }) => {
        events.push(`liveness ${session.host}:${session.id}`);
        // The real pure judgement over a faked registry read: the caller's own process is pid 200.
        return recordedSessionLivenessOf({ live, ownPids: new Set([200, 1]), session });
      },
      transport,
    },
    events,
    recorded,
  };
}

describe("pinAppSession", () => {
  it("records the vouched app session with exactly origin, record read and record write — no cmux event at all", async () => {
    const { deps, events, recorded } = fakes({});
    expect(unwrap(await pinAppSession({ claim: CLAIM, deps }))).toEqual({
      label: `app:${APP_ID}`,
      plan: { kind: "record" },
      wrote: true,
    });
    expect(recorded).toEqual([
      { appSessionId: APP_ID, nowIso: NOW, rerecordedFrom: undefined, session: CLAIM.session },
    ]);
    expect(events).toEqual(["lock", "origin", "record-read", "record-write", "release"]);
  });

  it("records over whatever cmux shows, since a flag no record stands behind names nobody and is never read", async () => {
    // The deps type has no cmux seam, so a restored or hand-set `pinned: true` has no way in: with no record the
    // plan is a fresh record of the caller, never a refusal and never another holder.
    const { deps, recorded } = fakes({ disposition: { kind: "absent" } });
    expect(unwrap(await pinAppSession({ claim: CLAIM, deps })).plan).toStrictEqual({ kind: "record" });
    expect(recorded).toEqual([
      { appSessionId: APP_ID, nowIso: NOW, rerecordedFrom: undefined, session: CLAIM.session },
    ]);
  });

  it("refuses on a held lock before the app or the record is read", async () => {
    const { deps, events, recorded } = fakes({ held: true });
    expect(unwrapErr(await pinAppSession({ claim: CLAIM, deps })).message).toBe(HELD_LOCK_MESSAGE);
    expect(recorded).toEqual([]);
    expect(events).toEqual(["lock"]);
  });

  it("writes nothing when the app refuses the origin claim, and releases the lock", async () => {
    const { deps, events, recorded } = fakes({
      answer: err({ code: "ORIGIN_REFUSED", kind: "refused", message: "that session runs another vendor id" }),
    });
    expect(unwrapErr(await pinAppSession({ claim: CLAIM, deps })).message).toBe(
      "the desktop app did not vouch for this session: that session runs another vendor id",
    );
    expect(recorded).toEqual([]);
    expect(events).toEqual(["lock", "origin", "release"]);
  });

  it("writes nothing while the record names another session in a cmux workspace — that move is a takeover", async () => {
    const { deps, events, recorded } = fakes({
      disposition: {
        kind: "pin",
        record: {
          pinnedAtIso: "2026-11-09T01:30:00.000Z",
          session: FORMER,
          workspaceId: "id-chair",
          workspaceRef: "workspace:7",
        },
      },
    });
    expect(unwrapErr(await pinAppSession({ claim: CLAIM, deps })).message).toBe(
      `the supervisor pin record names session ${FORMER.id} at workspace:7, so recording this session would replace ` +
        "it by precedence — take over with `slopweaver cmux takeover` instead",
    );
    expect(recorded).toEqual([]);
    expect(events).toEqual(["lock", "origin", "record-read", "release"]);
  });

  it("writes nothing while the record names another session at another app session", async () => {
    const { deps, recorded } = fakes({ disposition: appRecord({ appSessionId: OTHER_APP_ID, session: FORMER }) });
    expect(unwrapErr(await pinAppSession({ claim: CLAIM, deps })).message).toContain(`at app:${OTHER_APP_ID}`);
    expect(recorded).toEqual([]);
  });

  it("writes nothing for an unreadable record, which could name any session", async () => {
    const { deps, recorded } = fakes({
      disposition: { kind: "unreadable", named: [], why: "the supervisor pin does not parse" },
    });
    expect(unwrapErr(await pinAppSession({ claim: CLAIM, deps })).message).toBe(
      "the supervisor pin does not parse, and it could name any session, so it is not overwritten",
    );
    expect(recorded).toEqual([]);
  });

  it("writes nothing for a re-pin of the session already recorded, and releases the lock", async () => {
    const { deps, events, recorded } = fakes({
      disposition: appRecord({ appSessionId: APP_ID, session: CLAIM.session }),
    });
    expect(unwrap(await pinAppSession({ claim: CLAIM, deps }))).toEqual({
      label: `app:${APP_ID}`,
      plan: { kind: "already-recorded" },
      wrote: false,
    });
    expect(recorded).toEqual([]);
    expect(events).toEqual(["lock", "origin", "record-read", "release"]);
  });

  it("re-records the same app session under a new session id once the old one is gone, naming both kinds", async () => {
    const { deps, events, recorded } = fakes({ disposition: appRecord({ appSessionId: APP_ID, session: FORMER }) });
    const outcome = unwrap(await pinAppSession({ claim: CLAIM, deps }));
    expect(outcome).toEqual({ label: `app:${APP_ID}`, plan: { from: FORMER, kind: "re-record" }, wrote: true });
    expect(recorded).toEqual([{ appSessionId: APP_ID, nowIso: NOW, rerecordedFrom: FORMER, session: CLAIM.session }]);
    expect(reRecordLine({ from: FORMER, to: CLAIM.session, where: outcome.label })).toBe(
      `re-recorded the supervisor at app:${APP_ID} from Claude Code session ${FORMER.id} to Claude Code session ` +
        `${CLAUDE_ID} — the same seat under a new session id, not a takeover`,
    );
    expect(events).toEqual([
      "lock",
      "origin",
      "record-read",
      `liveness claude-code:${FORMER.id}`,
      "record-write",
      "release",
    ]);
  });

  it("refuses a re-record while the recorded session still runs elsewhere, writing nothing", async () => {
    const { deps, recorded } = fakes({
      disposition: appRecord({ appSessionId: APP_ID, session: FORMER }),
      live: ok([registry({ pid: 300, sessionId: FORMER.id })]),
    });
    expect(unwrapErr(await pinAppSession({ claim: CLAIM, deps })).message).toContain("still running (pid 300)");
    expect(recorded).toEqual([]);
  });

  it("refuses a re-record from a recorded Codex thread, whose liveness cannot be measured", async () => {
    const { deps, recorded } = fakes({ disposition: appRecord({ appSessionId: APP_ID, session: CODEX_FORMER }) });
    expect(unwrapErr(await pinAppSession({ claim: CLAIM, deps })).message).toContain(
      `names Codex thread ${CODEX_FORMER.id}, and whether it still runs could not be measured`,
    );
    expect(recorded).toEqual([]);
  });

  it("reports a record that would not write, with why", async () => {
    const { deps, events } = fakes({ writes: false });
    expect(unwrapErr(await pinAppSession({ claim: CLAIM, deps })).message).toBe(
      `the supervisor pin record for app:${APP_ID} would not write: the disk is full`,
    );
    expect(events.at(-1)).toBe("release");
  });
});
