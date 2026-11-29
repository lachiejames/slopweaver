/**
 * The console child's wait for a rebuild in flight: a wait that fits inside the caller's bound, one fixed deadline, a
 * manifest judged only when its text changes, and a stale replacement waited past — driven by a fake clock and a
 * scripted manifest, so no real time passes.
 */
import { describe, expect, it } from "vitest";

import {
  CONSOLE_CHILD_BOUND_ENV,
  CONSOLE_REBUILD_POLL_MS,
  CONSOLE_REBUILD_WAIT_MS,
  ConsoleChildBoundErrors,
  consoleRebuildBoundMs,
  REFUSAL_RESERVE_MS,
  type RebuildWaitSeams,
  readConsoleChildBound,
  rebuildPollStep,
  waitForFreshBuild,
} from "../../../builtCli/consoleRebuildWait.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

/**
 * Seams over a fake clock: each pause advances it, and the manifest read returns the script's entry for that poll
 * (its last entry thereafter). The texts judged are recorded, so a test can see what was and was not judged.
 */
function scripted({ manifests, fresh }: { manifests: readonly (string | undefined)[]; fresh: ReadonlySet<string> }): {
  seams: RebuildWaitSeams;
  judged: string[];
  pauses: number[];
} {
  let now = 1_000;
  let poll = 0;
  const judged: string[] = [];
  const pauses: number[] = [];
  const seams: RebuildWaitSeams = {
    isFresh: ({ text }) => {
      judged.push(text);
      return fresh.has(text);
    },
    nowMs: () => now,
    pause: ({ ms }) => {
      pauses.push(ms);
      now += ms;
      return Promise.resolve();
    },
    readManifest: () => {
      const index = Math.min(poll, manifests.length - 1);
      poll += 1;
      return manifests[index];
    },
  };
  return { judged, pauses, seams };
}

/** The whole cap, as every case not about the caller's bound waits. */
const CAP = CONSOLE_REBUILD_WAIT_MS;

describe("readConsoleChildBound", () => {
  it("reads no bound as null, and a whole number of milliseconds as itself", () => {
    expect(unwrap(readConsoleChildBound({ env: {} }))).toBe(null);
    expect(unwrap(readConsoleChildBound({ env: { [CONSOLE_CHILD_BOUND_ENV]: "20000" } }))).toBe(20_000);
    expect(unwrap(readConsoleChildBound({ env: { [CONSOLE_CHILD_BOUND_ENV]: "0" } }))).toBe(0);
  });

  it("refuses every value that is not a whole, safe number of milliseconds, naming the raw value", () => {
    const raws = ["", "-1", "20.5", "2e4", "20s", " 20000", "020000", "00", "1\n", "9007199254740993"];
    const read = raws.map((raw) => readConsoleChildBound({ env: { [CONSOLE_CHILD_BOUND_ENV]: raw } }));

    expect(read.map((result) => unwrapErr(result))).toEqual(
      raws.map((raw) => ConsoleChildBoundErrors.malformed({ raw })),
    );
    expect(ConsoleChildBoundErrors.malformed({ raw: "20s" }).message).toBe(
      'SLOPWEAVER_CONSOLE_CHILD_BOUND_MS is not a whole number of milliseconds: "20s"',
    );
  });
});

describe("consoleRebuildBoundMs", () => {
  it("spends the process's own run and the reserve from a short caller's bound", () => {
    expect(consoleRebuildBoundMs({ boundMs: 20_000, elapsedMs: 0 })).toBe(18_000);
    expect(consoleRebuildBoundMs({ boundMs: 20_000, elapsedMs: 750 })).toBe(17_250);
  });

  it("never waits past the cap, however long the caller allows", () => {
    expect(consoleRebuildBoundMs({ boundMs: 90_000, elapsedMs: 100 })).toBe(CAP);
  });

  it("is zero, never negative, once the reserve is all that is left", () => {
    expect(consoleRebuildBoundMs({ boundMs: 10_000, elapsedMs: 10_000 - REFUSAL_RESERVE_MS })).toBe(0);
    expect(consoleRebuildBoundMs({ boundMs: 10_000, elapsedMs: 9_999 })).toBe(0);
    expect(consoleRebuildBoundMs({ boundMs: 0, elapsedMs: 0 })).toBe(0);
  });

  it("keeps a 2 s reserve under a 30 s cap", () => {
    expect([REFUSAL_RESERVE_MS, CONSOLE_REBUILD_WAIT_MS]).toEqual([2_000, 30_000]);
  });
});

describe("rebuildPollStep", () => {
  it("pauses one poll interval while the deadline is far", () => {
    expect(rebuildPollStep({ elapsedMs: 0, waitMs: CAP })).toEqual({ delayMs: CONSOLE_REBUILD_POLL_MS, kind: "poll" });
  });

  it("clamps the last pause to the time left, so the deadline never moves", () => {
    expect(rebuildPollStep({ elapsedMs: CAP - 40, waitMs: CAP })).toEqual({ delayMs: 40, kind: "poll" });
    expect(rebuildPollStep({ elapsedMs: 17_900, waitMs: 18_000 })).toEqual({ delayMs: 100, kind: "poll" });
  });

  it("stops at the deadline exactly, and past it", () => {
    expect(rebuildPollStep({ elapsedMs: CAP, waitMs: CAP })).toEqual({ kind: "timed-out" });
    expect(rebuildPollStep({ elapsedMs: CAP + 1, waitMs: CAP })).toEqual({ kind: "timed-out" });
    expect(rebuildPollStep({ elapsedMs: 0, waitMs: 0 })).toEqual({ kind: "timed-out" });
  });

  it("polls every 250 ms", () => {
    expect(CONSOLE_REBUILD_POLL_MS).toBe(250);
  });
});

describe("waitForFreshBuild", () => {
  it("reads through the emit's missing manifest, and restarts on the fresh one the build writes last", async () => {
    const { seams, judged } = scripted({ fresh: new Set(["new"]), manifests: ["stale", undefined, undefined, "new"] });

    const outcome = await waitForFreshBuild({ judgedText: "stale", seams, waitMs: CAP });

    expect(outcome).toEqual({ kind: "fresh", waitedMs: 4 * CONSOLE_REBUILD_POLL_MS });
    expect(judged).toEqual(["new"]);
  });

  it("never judges the text the guard already judged, however many polls see it", async () => {
    const { seams, judged } = scripted({ fresh: new Set(["stale"]), manifests: ["stale"] });

    const outcome = await waitForFreshBuild({ judgedText: "stale", seams, waitMs: CAP });

    expect(outcome).toEqual({ kind: "timed-out", waitedMs: CAP });
    expect(judged).toEqual([]);
  });

  it("waits past a replacement that is itself stale, to the SAME deadline", async () => {
    const { seams, judged } = scripted({ fresh: new Set(["third"]), manifests: ["second", "second", "third"] });

    const outcome = await waitForFreshBuild({ judgedText: "first", seams, waitMs: CAP });

    expect(outcome).toEqual({ kind: "fresh", waitedMs: 3 * CONSOLE_REBUILD_POLL_MS });
    expect(judged).toEqual(["second", "third"]);
  });

  it("times out at the bound when no manifest ever lands, every pause inside it", async () => {
    const { seams, pauses } = scripted({ fresh: new Set(), manifests: [undefined] });

    const outcome = await waitForFreshBuild({ judgedText: "stale", seams, waitMs: CAP });

    expect(outcome).toEqual({ kind: "timed-out", waitedMs: CAP });
    expect(pauses.reduce((sum, ms) => sum + ms, 0)).toBe(CAP);
  });

  it("times out at a caller-derived wait that is no multiple of the poll, its last pause clamped", async () => {
    const { seams, pauses } = scripted({ fresh: new Set(), manifests: [undefined] });

    const outcome = await waitForFreshBuild({ judgedText: "stale", seams, waitMs: 17_100 });

    expect(outcome).toEqual({ kind: "timed-out", waitedMs: 17_100 });
    expect([pauses.length, pauses.at(-1)]).toEqual([69, 100]);
  });

  it("starts no read once a late timer has carried the clock past the deadline", async () => {
    let now = 0;
    let reads = 0;
    const seams: RebuildWaitSeams = {
      isFresh: () => true,
      nowMs: () => now,
      // A blocked event loop: the timer asked for one interval fires five seconds past the whole bound.
      pause: () => {
        now += CAP + 5_000;
        return Promise.resolve();
      },
      readManifest: () => {
        reads += 1;
        return "fresh";
      },
    };

    const outcome = await waitForFreshBuild({ judgedText: "stale", seams, waitMs: CAP });

    expect(outcome).toEqual({ kind: "timed-out", waitedMs: CAP + 5_000 });
    expect(reads).toBe(0);
  });

  it("starts no judgement once a read that began inside the bound has carried the clock past it", async () => {
    let now = 0;
    let judgements = 0;
    const seams: RebuildWaitSeams = {
      isFresh: () => {
        judgements += 1;
        return true;
      },
      nowMs: () => now,
      pause: ({ ms }) => {
        now += ms;
        return Promise.resolve();
      },
      // The first read starts at one poll interval and ends a whole bound later.
      readManifest: () => {
        now += CAP;
        return "fresh";
      },
    };

    const outcome = await waitForFreshBuild({ judgedText: "stale", seams, waitMs: CAP });

    expect(outcome).toEqual({ kind: "timed-out", waitedMs: CONSOLE_REBUILD_POLL_MS + CAP });
    expect(judgements).toBe(0);
  });
});
