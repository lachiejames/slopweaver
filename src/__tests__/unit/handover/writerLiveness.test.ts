import { describe, expect, it } from "vitest";

import type { RunWriter } from "../../../handover/runOwner.js";
import { appWitnessNotRead, type CodexAppWitness, classifyWriterLiveness } from "../../../handover/writerLiveness.js";
import { measured, unmeasurable } from "../../../measurement/status.js";

const AT = "2026-08-20T00:00:00.000Z";

/** The app session a Codex writer was dispatched into, in the witness cases. */
const APP_ID = "00000000-0000-4000-8000-0000000000c1";

/** A writer fixture; host and pid are what the classifier branches on, so each test names both explicitly. */
function writer({ host, pid }: { host?: RunWriter["host"]; pid: number | undefined }): RunWriter {
  const base = { atIso: AT, pid, sessionId: "session-one", worktree: "/wt" };
  return host === undefined ? base : { ...base, host };
}

/** A Codex writer bound to the app dispatch {@link APP_ID}, launched at {@link AT}. */
const BOUND_CODEX: RunWriter = { ...writer({ host: "codex", pid: 4242 }), appSessionId: APP_ID };

/** No app witness read — every surface but `handover claim`. */
const NOT_READ = appWitnessNotRead({ surface: "this test" });

/** The witness both legs prove gone: the app does not list it, and the ledger closed it after {@link AT}. */
const GONE: CodexAppWitness = {
  appSessionId: APP_ID,
  closedAtIso: measured({ value: "2026-08-20T00:18:01.000Z" }),
  hosted: measured({ value: false }),
  kind: "read",
};

/** The open-file scan's answer when no Codex process holds the thread. */
const NOT_OBSERVED = { kind: "not-observed", why: "no Codex process holds this thread's rollout" } as const;

/** A pid probe that must never be consulted — failing loudly beats silently passing the wrong branch. */
function neverPid(): boolean {
  throw new Error("processAlive consulted for a host-labelled writer");
}

/** A registry that must never be consulted. */
function neverRegistry(): never {
  throw new Error("sessionLive consulted for a non-Claude writer");
}

/** A Codex open-file scan that must never be consulted. */
function neverCodex(): never {
  throw new Error("codexThread consulted for a non-Codex writer");
}

/**
 * Classify a Codex writer no open file proves live, against one app witness.
 *
 * @returns the verdict
 */
function codexVerdict({
  codexApp,
  of,
}: {
  codexApp: CodexAppWitness;
  of: RunWriter;
}): ReturnType<typeof classifyWriterLiveness> {
  return classifyWriterLiveness({
    codexApp,
    codexThread: () => NOT_OBSERVED,
    processAlive: neverPid,
    sessionLive: neverRegistry,
    writer: of,
  });
}

describe("classifyWriterLiveness", () => {
  it("proves a Claude Code writer live only from a known-live session verdict", () => {
    const verdict = classifyWriterLiveness({
      codexApp: NOT_READ,
      codexThread: neverCodex,
      processAlive: neverPid,
      sessionLive: () => measured({ value: true }),
      writer: writer({ host: "claude-code", pid: 4242 }),
    });

    expect(verdict).toEqual({ kind: "live" });
  });

  it("proves a Claude Code writer dead only from a known-dead session verdict", () => {
    const verdict = classifyWriterLiveness({
      codexApp: NOT_READ,
      codexThread: neverCodex,
      processAlive: neverPid,
      sessionLive: () => measured({ value: false }),
      writer: writer({ host: "claude-code", pid: 4242 }),
    });

    expect(verdict).toEqual({ kind: "dead" });
  });

  it("keeps a Claude Code writer unknown when the registry is unmeasurable, carrying the reason", () => {
    const verdict = classifyWriterLiveness({
      codexApp: NOT_READ,
      codexThread: neverCodex,
      processAlive: neverPid,
      sessionLive: () => unmeasurable<boolean>({ why: "3 registry file(s) would not decode" }),
      writer: writer({ host: "claude-code", pid: 4242 }),
    });

    expect(verdict).toEqual({ kind: "unknown", why: "3 registry file(s) would not decode" });
  });

  it("proves a Codex writer live when a Codex process holds its thread open, consulting neither pid nor registry", () => {
    const asked: string[] = [];
    const verdict = classifyWriterLiveness({
      codexApp: GONE,
      codexThread: ({ threadId }) => {
        asked.push(threadId);
        return { kind: "live", path: "/Users/acme/.codex/thread-writer-locks/session-one.lock", pid: 77 };
      },
      processAlive: neverPid,
      sessionLive: neverRegistry,
      writer: BOUND_CODEX,
    });

    expect(verdict).toEqual({ kind: "live" });
    expect(asked).toEqual(["session-one"]);
  });

  it("keeps a Codex writer bound to no app dispatch unknown, never dead, carrying why", () => {
    expect(codexVerdict({ codexApp: GONE, of: writer({ host: "codex", pid: 4242 }) })).toEqual({
      kind: "unknown",
      why:
        "no Codex process holds this thread's rollout; no desktop-app dispatch is bound to this writer, so nothing " +
        "can witness it gone",
    });
  });

  it("calls a bound Codex writer dead when the app does not list its session and the ledger closed it after launch", () => {
    expect(codexVerdict({ codexApp: GONE, of: BOUND_CODEX })).toEqual({ kind: "dead" });
  });

  it("keeps a bound Codex writer unknown on a surface that read no app witness", () => {
    expect(codexVerdict({ codexApp: NOT_READ, of: BOUND_CODEX })).toEqual({
      kind: "unknown",
      why: "no Codex process holds this thread's rollout; this test does not read the desktop app's witness of a Codex writer",
    });
  });

  it("keeps it unknown when the app was silent", () => {
    const silent: CodexAppWitness = {
      ...GONE,
      hosted: unmeasurable({ why: "the app did not answer list within 5000ms" }),
    };

    expect(codexVerdict({ codexApp: silent, of: BOUND_CODEX })).toEqual({
      kind: "unknown",
      why:
        `no Codex process holds this thread's rollout; whether the desktop app still hosts app:${APP_ID} could not ` +
        "be read (the app did not answer list within 5000ms)",
    });
  });

  it("keeps it unknown when the app still lists the session, whatever the ledger says", () => {
    const listed: CodexAppWitness = { ...GONE, hosted: measured({ value: true }) };

    expect(codexVerdict({ codexApp: listed, of: BOUND_CODEX })).toEqual({
      kind: "unknown",
      why: `no Codex process holds this thread's rollout; the desktop app still lists app:${APP_ID}`,
    });
  });

  it("keeps it unknown when the ledger records no close: the app's word alone is not enough", () => {
    const unclosed: CodexAppWitness = { ...GONE, closedAtIso: measured({ value: undefined }) };

    expect(codexVerdict({ codexApp: unclosed, of: BOUND_CODEX })).toEqual({
      kind: "unknown",
      why:
        `no Codex process holds this thread's rollout; the desktop app does not list app:${APP_ID}, but the ` +
        "session ledger records no close of it",
    });
  });

  it("keeps it unknown when the ledger did not read", () => {
    const unread: CodexAppWitness = { ...GONE, closedAtIso: unmeasurable({ why: "EACCES" }) };

    expect(codexVerdict({ codexApp: unread, of: BOUND_CODEX }).kind).toBe("unknown");
  });

  it("keeps it unknown when the ledger closed the session before the writer launched, or at the same instant", () => {
    const before: CodexAppWitness = { ...GONE, closedAtIso: measured({ value: "2026-08-19T23:59:59.000Z" }) };
    const same: CodexAppWitness = { ...GONE, closedAtIso: measured({ value: AT }) };

    expect(codexVerdict({ codexApp: before, of: BOUND_CODEX })).toEqual({
      kind: "unknown",
      why:
        `no Codex process holds this thread's rollout; the session ledger closed app:${APP_ID} at ` +
        `2026-08-19T23:59:59.000Z, not after this writer launched at ${AT}`,
    });
    expect(codexVerdict({ codexApp: same, of: BOUND_CODEX }).kind).toBe("unknown");
  });

  it("keeps it unknown when the witness read was about a different app session", () => {
    const other: CodexAppWitness = { ...GONE, appSessionId: "00000000-0000-4000-8000-0000000000ff" };

    expect(codexVerdict({ codexApp: other, of: BOUND_CODEX }).kind).toBe("unknown");
  });

  it("uses a dead pid only for a hostless legacy writer", () => {
    const verdict = classifyWriterLiveness({
      codexApp: NOT_READ,
      codexThread: neverCodex,
      processAlive: () => false,
      sessionLive: neverRegistry,
      writer: writer({ host: undefined, pid: 4242 }),
    });

    expect(verdict).toEqual({ kind: "dead" });
  });

  it("keeps a hostless writer unknown when its pid is alive", () => {
    const verdict = classifyWriterLiveness({
      codexApp: NOT_READ,
      codexThread: neverCodex,
      processAlive: () => true,
      sessionLive: neverRegistry,
      writer: writer({ host: undefined, pid: 4242 }),
    });

    expect(verdict).toEqual({ kind: "unknown", why: "the journal predates host-labelled ownership" });
  });

  it("keeps a hostless writer unknown when it recorded no pid at all", () => {
    const verdict = classifyWriterLiveness({
      codexApp: NOT_READ,
      codexThread: neverCodex,
      processAlive: neverPid,
      sessionLive: neverRegistry,
      writer: writer({ host: undefined, pid: undefined }),
    });

    expect(verdict).toEqual({ kind: "unknown", why: "the journal predates host-labelled ownership" });
  });
});
