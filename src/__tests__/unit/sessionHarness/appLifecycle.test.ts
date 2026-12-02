/*
 * An app session's lifecycle off one list answer, and the two-look rule a bounded park and `session close-done` close
 * on: idle on both looks or nothing closes.
 */
import { describe, expect, it } from "vitest";

import { err, ok, type Result } from "#lib/result.js";
import {
  type AppLifecycle,
  appLifecycleOf,
  twoIdleLooks,
  twoLooksDetail,
} from "../../../sessionHarness/appLifecycle.js";
import type { AppSessionSnapshot } from "../../../sessionHarness/appProtocol.js";
import { type SessionHarnessError, SessionHarnessErrors } from "../../../sessionHarness/errors.js";

const SNAPSHOT: AppSessionSnapshot = {
  directory: "/work/acme",
  handle: "app:0b5e",
  ledgerKey: "abc-1",
  openedAtIso: "2026-11-09T01:00:00.000Z",
  sessionId: "0b5e",
  state: "idle",
  title: "abc-1",
  vendor: "claude",
};

/** A look that answers each call with the next scripted result, counting the calls. */
function looks({ answers }: { answers: readonly Result<AppLifecycle, SessionHarnessError>[] }): {
  look: () => Promise<Result<AppLifecycle, SessionHarnessError>>;
  calls: () => number;
} {
  let calls = 0;
  return {
    calls: () => calls,
    look: async () => {
      const answer = answers[calls]!;
      calls += 1;
      return answer;
    },
  };
}

const noPause = async (): Promise<void> => undefined;

describe("appLifecycleOf", () => {
  it.each([
    { expected: "starting", state: "starting" },
    { expected: "idle", state: "idle" },
    { expected: "running", state: "running" },
    { expected: "running", state: "stopping" },
    { expected: "failed", state: "failed" },
    { expected: "absent", state: "closed" },
  ] as const)("reads $state as $expected", ({ state, expected }) => {
    expect(appLifecycleOf({ sessionId: "0b5e", snapshots: [{ ...SNAPSHOT, state }] })).toBe(expected);
  });

  it("reads a session the app does not list as absent", () => {
    expect(appLifecycleOf({ sessionId: "1c6f", snapshots: [SNAPSHOT] })).toBe("absent");
    expect(appLifecycleOf({ sessionId: "1c6f", snapshots: [] })).toBe("absent");
  });
});

describe("twoIdleLooks", () => {
  it("calls a session idle only when both looks read idle", async () => {
    const scripted = looks({ answers: [ok("idle"), ok("idle")] });
    expect(await twoIdleLooks({ look: scripted.look, pause: noPause })).toEqual({ kind: "idle" });
    expect(scripted.calls()).toBe(2);
  });

  it("stops at a first look that is not idle", async () => {
    const scripted = looks({ answers: [ok("running")] });
    expect(await twoIdleLooks({ look: scripted.look, pause: noPause })).toEqual({
      kind: "not-idle",
      seen: ["running"],
    });
    expect(scripted.calls()).toBe(1);
  });

  it("refuses a session that turned busy between the looks", async () => {
    const scripted = looks({ answers: [ok("idle"), ok("starting")] });
    expect(await twoIdleLooks({ look: scripted.look, pause: noPause })).toEqual({
      kind: "not-idle",
      seen: ["idle", "starting"],
    });
  });

  it("names a look that could not be read", async () => {
    const failure = SessionHarnessErrors.unavailable({
      causeCode: "ENOENT",
      message: "open the app",
      operation: "list",
    });
    const scripted = looks({ answers: [ok("idle"), err(failure)] });
    expect(await twoIdleLooks({ look: scripted.look, pause: noPause })).toEqual({
      kind: "unreadable",
      message: failure.message,
    });
  });
});

describe("twoLooksDetail", () => {
  it("names what each look read, or why a look could not be read", () => {
    expect(twoLooksDetail({ handle: "app:0b5e", looks: { kind: "not-idle", seen: ["idle", "failed"] } })).toBe(
      "app:0b5e read idle then failed, and only a session idle on two looks is closed",
    );
    expect(twoLooksDetail({ handle: "app:0b5e", looks: { kind: "unreadable", message: "socket closed" } })).toBe(
      "app:0b5e could not be read idle twice: socket closed",
    );
  });
});
