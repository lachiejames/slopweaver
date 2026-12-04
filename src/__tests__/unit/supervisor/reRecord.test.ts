/**
 * A re-record's pure half: whether the recorded session still runs elsewhere, the verdict that refuses unless it is
 * measured gone, and the line that names both sessions' hosts so the journal shows it was no takeover.
 */
import { describe, expect, it } from "vitest";

import { err, ok, unwrap, unwrapErr } from "../../../lib/result.js";
import type { SessionRecord } from "../../../sessions/liveSessions.js";
import {
  ancestorPids,
  ReRecordErrors,
  recordedSessionLivenessOf,
  reRecordLine,
  reRecordVerdict,
  sessionKindLabel,
} from "../../../supervisor/reRecord.js";
import type { VisibleSupervisorSession } from "../../../supervisor/session.js";

const RECORDED: VisibleSupervisorSession = { host: "claude-code", id: "a0000140-0000-4000-8000-0000000000c1" };
const CALLER: VisibleSupervisorSession = { host: "claude-code", id: "a0000140-0000-4000-8000-0000000000c2" };
const CODEX: VisibleSupervisorSession = { host: "codex", id: "a0000140-0000-4000-8000-0000000000d1" };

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

describe("recordedSessionLivenessOf", () => {
  it("is gone when no live registry record carries the recorded id", () => {
    expect(
      recordedSessionLivenessOf({
        live: ok([registry({ pid: 200, sessionId: CALLER.id })]),
        ownPids: new Set([200, 1]),
        session: RECORDED,
      }),
    ).toStrictEqual({ kind: "gone" });
  });

  it("is alive, naming the pid, when the recorded id runs on a process outside the caller's tree", () => {
    expect(
      recordedSessionLivenessOf({
        live: ok([registry({ pid: 300, sessionId: RECORDED.id })]),
        ownPids: new Set([200, 1]),
        session: RECORDED,
      }),
    ).toStrictEqual({ kind: "alive", pid: 300 });
  });

  it("is gone when the recorded id survives only on the caller's own process, as after a /clear", () => {
    expect(
      recordedSessionLivenessOf({
        live: ok([registry({ pid: 200, sessionId: RECORDED.id })]),
        ownPids: new Set([250, 200, 1]),
        session: RECORDED,
      }),
    ).toStrictEqual({ kind: "gone" });
  });

  it("is alive when the id runs both on the caller's own process and on another", () => {
    expect(
      recordedSessionLivenessOf({
        live: ok([registry({ pid: 200, sessionId: RECORDED.id }), registry({ pid: 300, sessionId: RECORDED.id })]),
        ownPids: new Set([200, 1]),
        session: RECORDED,
      }),
    ).toStrictEqual({ kind: "alive", pid: 300 });
  });

  it("is unmeasured, carrying the read's why, when the registry or process table would not say", () => {
    expect(
      recordedSessionLivenessOf({ live: err("ps would not run"), ownPids: new Set([200]), session: RECORDED }),
    ).toStrictEqual({ kind: "unmeasured", why: "ps would not run" });
  });

  it("is unmeasured for a Codex thread, which has no registry to read, even beside a matching record", () => {
    expect(
      recordedSessionLivenessOf({
        live: ok([registry({ pid: 300, sessionId: CODEX.id })]),
        ownPids: new Set([200]),
        session: CODEX,
      }),
    ).toStrictEqual({ kind: "unmeasured", why: "a Codex thread has no session registry to read its liveness from" });
  });
});

describe("ancestorPids", () => {
  it("walks from the pid up through every ancestor the table holds", () => {
    const rows = [
      { pid: 1, ppid: 0 },
      { pid: 100, ppid: 1 },
      { pid: 200, ppid: 100 },
      { pid: 300, ppid: 1 },
    ];
    expect([...ancestorPids({ pid: 200, rows })]).toStrictEqual([200, 100, 1]);
  });

  it("stops at a pid the table does not hold", () => {
    expect([...ancestorPids({ pid: 200, rows: [{ pid: 200, ppid: 150 }] })]).toStrictEqual([200, 150]);
  });

  it("stops at a cycle rather than looping", () => {
    const rows = [
      { pid: 200, ppid: 300 },
      { pid: 300, ppid: 200 },
    ];
    expect([...ancestorPids({ pid: 200, rows })]).toStrictEqual([200, 300]);
  });
});

describe("reRecordVerdict", () => {
  it("allows a re-record only when the recorded session is measured gone", () => {
    const verdict = reRecordVerdict({ from: RECORDED, liveness: { kind: "gone" } });
    expect(verdict.isOk()).toBe(true);
    expect(unwrap(verdict)).toBeUndefined();
  });

  it("refuses while the recorded session is alive elsewhere, naming its pid and the takeover", () => {
    const refused = unwrapErr(reRecordVerdict({ from: RECORDED, liveness: { kind: "alive", pid: 300 } }));
    expect(refused).toStrictEqual(ReRecordErrors.alive({ from: RECORDED, pid: 300 }));
    expect(refused.message).toBe(
      `the supervisor pin record names Claude Code session ${RECORDED.id}, which is still running (pid 300) outside ` +
        "this session, so re-recording here would seat a second chair — the seat moves between two live sessions " +
        "only by `slopweaver cmux takeover`",
    );
  });

  it("refuses when liveness could not be measured, never taking it for gone", () => {
    const refused = unwrapErr(reRecordVerdict({ from: CODEX, liveness: { kind: "unmeasured", why: "no registry" } }));
    expect(refused.code).toBe("RECORDED_SESSION_UNMEASURED");
    expect(refused.message).toBe(
      `the supervisor pin record names Codex thread ${CODEX.id}, and whether it still runs could not be measured ` +
        "(no registry), so it is not re-recorded to this session — take over with `slopweaver cmux takeover` instead",
    );
  });
});

describe("sessionKindLabel and reRecordLine", () => {
  it("names each host", () => {
    expect(sessionKindLabel({ session: RECORDED })).toBe(`Claude Code session ${RECORDED.id}`);
    expect(sessionKindLabel({ session: CODEX })).toBe(`Codex thread ${CODEX.id}`);
  });

  it("names both sessions with their hosts, the location, and that it was not a takeover", () => {
    expect(reRecordLine({ from: CODEX, to: CALLER, where: "workspace:7" })).toBe(
      `re-recorded the supervisor at workspace:7 from Codex thread ${CODEX.id} to Claude Code session ` +
        `${CALLER.id} — the same seat under a new session id, not a takeover`,
    );
  });
});
