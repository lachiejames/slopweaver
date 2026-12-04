/**
 * The pure chair half of `fleet recover`: one look at a restarted chair, and the line the result carries.
 */
import { describe, expect, it } from "vitest";

import {
  judgeRecoveryChair,
  type RecoveryRestartAttempt,
  reconfirmedRestart,
  recoveryChairResultOf,
  restartFallsBack,
} from "../../../fleet/recoveryChair.js";

const DOWN = { kind: "down", why: "no supervisor is pinned" } as const;

describe("judgeRecoveryChair", () => {
  const mine = { appSessionId: "chair-1", kind: "app" } as const;
  const none = { kind: "none" } as const;
  const open = { kind: "open" } as const;
  const running = { state: "running" } as const;

  it("calls the chair restarted only once the pin names it and the app still runs it", () => {
    expect(
      judgeRecoveryChair({ deadlinePassed: false, pin: mine, run: open, sessionId: "chair-1", snapshot: running }),
    ).toEqual({ kind: "restarted" });
    expect(
      judgeRecoveryChair({
        deadlinePassed: false,
        pin: { appSessionId: "someone-else", kind: "app" },
        run: open,
        sessionId: "chair-1",
        snapshot: running,
      }),
    ).toEqual({ kind: "waiting" });
  });

  it("calls a chair that ended, or that the app no longer lists, ended when it never took the pin", () => {
    expect(
      judgeRecoveryChair({
        deadlinePassed: false,
        pin: none,
        run: open,
        sessionId: "chair-1",
        snapshot: { state: "stopping" },
      }),
    ).toEqual({
      kind: "ended",
      reason: "the new chair was stopping before it took the pin",
      retire: true,
      stillRunning: false,
    });
    expect(
      judgeRecoveryChair({ deadlinePassed: false, pin: none, run: open, sessionId: "chair-1", snapshot: undefined }),
    ).toEqual({
      kind: "ended",
      reason: "the new chair left the app's list before it took the pin",
      retire: true,
      stillRunning: false,
    });
  });

  it("calls a chair that took the pin and then ended lost, never restarted and never ended", () => {
    expect(
      judgeRecoveryChair({
        deadlinePassed: false,
        pin: mine,
        run: open,
        sessionId: "chair-1",
        snapshot: { state: "stopping" },
      }),
    ).toEqual({ kind: "lost", reason: "the new chair took the pin, then was stopping" });
    expect(
      judgeRecoveryChair({ deadlinePassed: false, pin: mine, run: open, sessionId: "chair-1", snapshot: undefined }),
    ).toEqual({ kind: "lost", reason: "the new chair took the pin, then left the app's list" });
  });

  it("calls a chair still running at the deadline starting, saying when the pin could not be read", () => {
    expect(
      judgeRecoveryChair({ deadlinePassed: true, pin: none, run: open, sessionId: "chair-1", snapshot: running }),
    ).toEqual({ kind: "starting", reason: "the new chair is running and has not taken the pin yet" });
    expect(
      judgeRecoveryChair({
        deadlinePassed: true,
        pin: { kind: "unreadable", why: "not JSON" },
        run: open,
        sessionId: "chair-1",
        snapshot: running,
      }),
    ).toEqual({ kind: "starting", reason: "the new chair is running, and the pin could not be read: not JSON" });
  });

  it("calls a running chair whose run asked the owner ended before the deadline, its card still to close", () => {
    expect(
      judgeRecoveryChair({
        deadlinePassed: false,
        pin: none,
        run: { kind: "asked-owner" },
        sessionId: "chair-1",
        snapshot: running,
      }),
    ).toEqual({
      kind: "ended",
      reason: "the new chair asked the owner a question before it took the pin, which a Recovery chair never does",
      retire: true,
      stillRunning: true,
    });
  });

  it("calls a running chair whose run ended ended, and leaves a row its run already closed unretired", () => {
    const reason = "the new chair ended its run before it took the pin";
    expect(
      judgeRecoveryChair({
        deadlinePassed: false,
        pin: none,
        run: { kind: "ended" },
        sessionId: "c",
        snapshot: running,
      }),
    ).toEqual({ kind: "ended", reason, retire: true, stillRunning: true });
    expect(
      judgeRecoveryChair({
        deadlinePassed: false,
        pin: none,
        run: { kind: "row-closed" },
        sessionId: "c",
        snapshot: running,
      }),
    ).toEqual({ kind: "ended", reason, retire: false, stillRunning: true });
  });

  it("keeps waiting on a chair whose run has not started, is open, or cannot be read", () => {
    const runs = [{ kind: "not-started" }, open, { kind: "unreadable", why: "EACCES" }] as const;
    expect(
      runs.map((run) =>
        judgeRecoveryChair({ deadlinePassed: false, pin: none, run, sessionId: "chair-1", snapshot: running }),
      ),
    ).toEqual([{ kind: "waiting" }, { kind: "waiting" }, { kind: "waiting" }]);
  });

  it("calls a chair that took the pin restarted even when its run later asked the owner", () => {
    expect(
      judgeRecoveryChair({
        deadlinePassed: false,
        pin: mine,
        run: { kind: "asked-owner" },
        sessionId: "chair-1",
        snapshot: running,
      }),
    ).toEqual({ kind: "restarted" });
  });
});

describe("recoveryChairResultOf", () => {
  const refused: RecoveryRestartAttempt = {
    alias: "claude-1",
    outcome: "spawn-refused",
    reason: "the spawn refused claude-1",
    vendor: "claude",
  };

  it("says why a down chair stayed down, naming the last plan tried", () => {
    expect(recoveryChairResultOf({ reading: DOWN, restarts: [refused] })).toEqual({
      outcome: "not-restarted",
      reason:
        "no supervisor is running: no supervisor is pinned; the last chair tried, on Claude plan claude-1, the spawn refused claude-1",
      restarts: [refused],
    });
  });

  it("names the plan a starting chair runs on", () => {
    const starting: RecoveryRestartAttempt = {
      alias: "codex-1",
      outcome: "starting",
      reason: "the new chair is running and has not taken the pin yet",
      vendor: "codex",
    };
    expect(recoveryChairResultOf({ reading: DOWN, restarts: [refused, starting] }).reason).toBe(
      "a new supervisor is starting on Codex plan codex-1: the new chair is running and has not taken the pin yet",
    );
  });
});

describe("reconfirmedRestart", () => {
  const restarted: RecoveryRestartAttempt = {
    alias: "claude-1",
    outcome: "restarted",
    reason: "it took the supervisor pin",
    sessionId: "chair-1",
    vendor: "claude",
  };
  const mine = { appSessionId: "chair-1", kind: "app" } as const;

  it("keeps a restarted chair restarted only while the pin names it and the app runs it", () => {
    expect(reconfirmedRestart({ attempt: restarted, pin: mine, snapshot: { state: "running" } })).toEqual(restarted);
  });

  it("calls a restarted chair lost once it ended, left the list, or the pin moved off it", () => {
    const elsewhere = { appSessionId: "chair-9", kind: "app" } as const;
    const looks = [
      reconfirmedRestart({ attempt: restarted, pin: mine, snapshot: { state: "failed" } }),
      reconfirmedRestart({ attempt: restarted, pin: mine, snapshot: undefined }),
      reconfirmedRestart({ attempt: restarted, pin: elsewhere, snapshot: { state: "running" } }),
    ];
    expect(looks.map((look) => `${look.outcome}: ${look.reason}`)).toEqual([
      "lost: the new chair took the pin, then was failed",
      "lost: the new chair took the pin, then left the app's list",
      "lost: the new chair took the pin, then the pin moved off it",
    ]);
  });

  it("leaves an attempt that was not restarted as it was", () => {
    const starting: RecoveryRestartAttempt = { ...restarted, outcome: "starting", reason: "still starting" };
    expect(reconfirmedRestart({ attempt: starting, pin: { kind: "none" }, snapshot: undefined })).toEqual(starting);
  });
});

describe("restartFallsBack", () => {
  it("falls back only from a chair that left nothing running", () => {
    const outcomes = ["restarted", "starting", "spawn-refused", "ended", "lost", "deadline"] as const;
    expect(
      outcomes.map((outcome) => restartFallsBack({ attempt: { alias: "a", outcome, reason: "r", vendor: "claude" } })),
    ).toEqual([false, false, true, true, false, false]);
  });
});
