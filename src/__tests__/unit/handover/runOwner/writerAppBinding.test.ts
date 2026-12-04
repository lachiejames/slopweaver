/*
 * `writerOf` binds a Codex writer to the desktop-app session it was dispatched into: the `app:<id>` target of the
 * `dispatched` line its own first `launched` or `claimed` line answered — written by the supervisor BEFORE the cycle's
 * `started`. No other writer is bound, and a resume never takes a dispatch, so no writer is bound to a stranger's.
 */
import { describe, expect, it } from "vitest";

import type { RunEvent } from "../../../../handover/ledger.js";
import { writerOf } from "../../../../handover/runOwner.js";
import { appSessionIdOfTarget, pendingDispatchedApp } from "../../../../handover/runWriterAppBinding.js";
import { AT, MINE, STARTED, THEIRS } from "./harness.js";

const APP_ID = "00000000-0000-4000-8000-0000000000c1";

/**
 * A supervisor's dispatch, into the app session by default.
 *
 * @returns the `dispatched` event
 */
function dispatched({ target = `app:${APP_ID}` }: { target?: string } = {}): RunEvent {
  return { atIso: AT, by: "supervisor", kind: "dispatched", target };
}

/**
 * A session's own launch, a Codex one by default.
 *
 * @returns the `launched` event
 */
function launch({
  atIso = "2026-08-05T16:03:00.000Z",
  host = "codex",
  sessionId = THEIRS,
}: {
  atIso?: string;
  host?: "codex" | "claude-code";
  sessionId?: string;
} = {}): RunEvent {
  return { atIso, host, kind: "launched", pid: 4602, sessionId, worktree: "/wt/theirs" };
}

/**
 * A resume by one session.
 *
 * @returns the `resumed` event
 */
function resumed({ atIso, sessionId }: { atIso: string; sessionId: string }): RunEvent {
  return { atIso, attempt: undefined, kind: "resumed", pid: 5, sessionId };
}

describe("writerOf — the app dispatch a Codex writer answered", () => {
  it("binds the dispatch written before the cycle's start to the Codex launch that answered it", () => {
    expect(writerOf({ events: [dispatched(), STARTED, launch()] })).toEqual({
      appSessionId: APP_ID,
      atIso: "2026-08-05T16:03:00.000Z",
      host: "codex",
      pid: 4602,
      sessionId: THEIRS,
      worktree: "/wt/theirs",
    });
  });

  it("binds a dispatch inside the cycle to a later Codex claim", () => {
    const claim: RunEvent = {
      atIso: AT,
      host: "codex",
      kind: "claimed",
      pid: 9,
      sessionId: MINE,
      why: "dispatched here",
      worktree: "/wt",
    };

    expect(writerOf({ events: [STARTED, dispatched(), claim] })!.appSessionId).toBe(APP_ID);
  });

  it("binds nothing to a Claude Code launch, a cmux dispatch, or a launch no dispatch preceded", () => {
    expect(
      writerOf({ events: [dispatched(), STARTED, launch({ host: "claude-code" })] })!.appSessionId,
    ).toBeUndefined();
    expect(
      writerOf({ events: [dispatched({ target: "workspace:177" }), STARTED, launch()] })!.appSessionId,
    ).toBeUndefined();
    expect(writerOf({ events: [STARTED, launch()] })!.appSessionId).toBeUndefined();
  });

  it("spends a dispatch on the first identity line, so a later launch does not inherit it", () => {
    const relaunch = launch({ atIso: "2026-08-05T17:00:00.000Z", sessionId: MINE });

    expect(writerOf({ events: [dispatched(), STARTED, launch(), relaunch] })!.appSessionId).toBeUndefined();
  });

  it("keeps the binding across the same session's resume and drops it for a different session's", () => {
    const same = resumed({ atIso: "2026-08-05T16:10:00.000Z", sessionId: THEIRS });
    const other = resumed({ atIso: "2026-08-05T16:20:00.000Z", sessionId: MINE });

    expect(writerOf({ events: [dispatched(), STARTED, launch(), same] })!.appSessionId).toBe(APP_ID);
    expect(writerOf({ events: [dispatched(), STARTED, launch(), same, other] })!.appSessionId).toBeUndefined();
  });

  it("never binds a dispatch to a resume, even the first identity line after it", () => {
    const resume = resumed({ atIso: "2026-08-05T16:10:00.000Z", sessionId: THEIRS });

    expect(writerOf({ events: [dispatched(), STARTED, resume] })!.appSessionId).toBeUndefined();
  });
});

describe("appSessionIdOfTarget — the app id a dispatch target names", () => {
  it("reads the id after the app prefix", () => {
    expect(appSessionIdOfTarget({ target: `app:${APP_ID}` })).toBe(APP_ID);
  });

  it("reads nothing from a cmux target, a bare or blank prefix, or no target", () => {
    expect(appSessionIdOfTarget({ target: "workspace:177" })).toBeUndefined();
    expect(appSessionIdOfTarget({ target: "app:" })).toBeUndefined();
    expect(appSessionIdOfTarget({ target: "app:   " })).toBeUndefined();
    expect(appSessionIdOfTarget({ target: undefined })).toBeUndefined();
  });
});

describe("pendingDispatchedApp — the newest app dispatch no identity line answered", () => {
  it("leaves the newest app dispatch pending", () => {
    expect(pendingDispatchedApp({ events: [dispatched({ target: "workspace:1" }), dispatched()] })).toBe(APP_ID);
  });

  it("clears on an identity line, and on a later cmux dispatch", () => {
    expect(pendingDispatchedApp({ events: [dispatched(), launch()] })).toBeUndefined();
    expect(pendingDispatchedApp({ events: [dispatched(), dispatched({ target: "workspace:1" })] })).toBeUndefined();
  });

  it("is nothing when no dispatch was written", () => {
    expect(pendingDispatchedApp({ events: [] })).toBeUndefined();
  });
});
