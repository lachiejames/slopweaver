/*
 * Cancelling a train's abandoned run over plain seams: a scripted run read, a cancel that is logged, and a clock that
 * moves one step per read. What is pinned is that a completed run is never cancelled, that a cancel is sent once and
 * read back until the run completes, and that every way the cancel can fall short is said, naming the run.
 */
import { describe, expect, it } from "vitest";

import { cancelUnfinishedRun, TRAIN_CANCEL_READBACK_MS } from "../../../../../cli/commands/github/lapTrainCancel.js";
import type { WorkflowRunState } from "../../../../../corpus/github/workflowRuns.js";
import { toIngestError } from "../../../../../lib/ingestError.js";
import { err, errAsync, ok, okAsync, type Result, type ResultAsync } from "../../../../../lib/result.js";

const URL = "https://github.com/o/r/actions/runs/9";
const AT = { owner: "o", repo: "r", runId: 9 };

/** One read of the run, `status` as given. */
function runWith({ status }: { status: string }): WorkflowRunState {
  return {
    conclusion: null,
    event: "workflow_dispatch",
    headSha: "a".repeat(40),
    htmlUrl: URL,
    id: 9,
    name: "ci",
    runAttempt: 1,
    status,
    workflowId: 42,
  };
}

/** Run a cancel over scripted reads, the last repeating, and a clock that moves `stepMs` per read and by every wait. */
async function cancelOver({
  reads,
  cancel = ok(undefined),
  stepMs = 0,
}: {
  reads: readonly ResultAsync<WorkflowRunState, ReturnType<typeof toIngestError>>[];
  cancel?: Result<void>;
  stepMs?: number;
}): Promise<{
  readonly lines: readonly string[];
  readonly cancels: number;
  readonly waits: number;
  readonly waitedMs: readonly number[];
}> {
  let read = 0;
  let cancels = 0;
  let waits = 0;
  let clock = 0;
  const waitedMs: number[] = [];
  const lines = await cancelUnfinishedRun({
    api: {
      run: () => {
        const answer = reads[Math.min(read, reads.length - 1)]!;
        read += 1;
        clock += stepMs;
        return answer;
      },
    },
    at: AT,
    cancelThroughDoor: async () => {
      cancels += 1;
      return cancel;
    },
    deps: {
      now: () => new Date(Date.UTC(2026, 11, 4) + clock),
      wait: async ({ ms }) => {
        waits += 1;
        waitedMs.push(ms);
        clock += ms;
      },
    },
    htmlUrl: URL,
  });
  return { cancels, lines, waitedMs, waits };
}

const RUNNING = okAsync<WorkflowRunState, ReturnType<typeof toIngestError>>(runWith({ status: "in_progress" }));
const DONE = okAsync<WorkflowRunState, ReturnType<typeof toIngestError>>(runWith({ status: "completed" }));
const READ_FAILED = errAsync<WorkflowRunState, ReturnType<typeof toIngestError>>(
  toIngestError({ error: new Error("the read timed out"), operation: "run" }),
);

describe("cancelUnfinishedRun", () => {
  it("sends no cancel for a run that has already completed, and says nothing", async () => {
    const outcome = await cancelOver({ reads: [DONE] });
    expect(outcome.cancels).toBe(0);
    expect(outcome.lines).toEqual([]);
  });

  it("cancels a running run once and reads it back until it completes", async () => {
    const outcome = await cancelOver({ reads: [RUNNING, RUNNING, DONE] });
    expect(outcome.cancels).toBe(1);
    expect(outcome.waits).toBe(1);
    expect(outcome.lines).toEqual([`the run was cancelled, so it spends no more hosted minutes (${URL})`]);
  });

  it("sends no cancel when whether the run is going cannot be read, and says so", async () => {
    const outcome = await cancelOver({ reads: [READ_FAILED] });
    expect(outcome.cancels).toBe(0);
    expect(outcome.lines).toEqual([
      `whether the run is still going could not be read (the read timed out), so it was not cancelled; check ${URL}`,
    ]);
  });

  it("says every line of a cancel the door refused or GitHub failed, naming the run", async () => {
    const outcome = await cancelOver({ cancel: err(["the door refused it", "on this ground"]), reads: [RUNNING] });
    expect(outcome.cancels).toBe(1);
    expect(outcome.lines).toEqual([
      `the run was not cancelled and may still spend hosted minutes — the door refused it (${URL})`,
      `the run was not cancelled and may still spend hosted minutes — on this ground (${URL})`,
    ]);
  });

  it("says a read-back that failed after the cancel was accepted", async () => {
    const outcome = await cancelOver({ reads: [RUNNING, READ_FAILED] });
    expect(outcome.lines).toEqual([
      `the run was asked to cancel, but reading it back failed (the read timed out); check ${URL}`,
    ]);
  });

  it("cuts the last wait to what is left of the bound, so the overdue line lands at it and not a backoff past it", async () => {
    const outcome = await cancelOver({ reads: [RUNNING] });
    const total = outcome.waitedMs.reduce((sum, ms) => sum + ms, 0);
    expect(total).toBe(TRAIN_CANCEL_READBACK_MS);
    expect(outcome.waitedMs).toEqual([10_000, 20_000, 30_000, 45_000, 60_000, 60_000, 60_000, 15_000]);
    expect(outcome.lines).toEqual([
      `the run was asked to cancel but was still in_progress after 5 minutes, so it may still spend hosted minutes; check ${URL}`,
    ]);
  });

  it("says a run still going once the read-back's bound has passed", async () => {
    const outcome = await cancelOver({ reads: [RUNNING], stepMs: TRAIN_CANCEL_READBACK_MS / 2 + 1 });
    expect(outcome.cancels).toBe(1);
    expect(outcome.lines).toEqual([
      `the run was asked to cancel but was still in_progress after 5 minutes, so it may still spend hosted minutes; check ${URL}`,
    ]);
  });
});
