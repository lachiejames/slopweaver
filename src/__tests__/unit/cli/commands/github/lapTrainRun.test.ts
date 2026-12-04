/*
 * `github lap --train` end to end over plain fakes: the batch fixture's chain and landings, and a scripted train
 * surface whose run and jobs advance one read at a time. What is pinned is the order of the train's writes, that a
 * red, empty, unpublished or overdue run lands nothing, that the branch is deleted only at the tested commit and only
 * after this train published it, and that its delete comes before any landing, so a branch that will not go lands nothing.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createLapCleanupRegistry } from "../../../../../cli/commands/github/lapCleanup.js";
import { withLapCleanup } from "../../../../../cli/commands/github/lapCleanupDeps.js";
import type { GithubLapDeps } from "../../../../../cli/commands/github/lapDeps.js";
import { LapErrors } from "../../../../../cli/commands/github/lapErrors.js";
import { runGithubLap } from "../../../../../cli/commands/github/lapRun.js";
import type { TrainJob } from "../../../../../cli/commands/github/lapTrainCore.js";
import { TRAIN_RUN_TIMEOUT_MS } from "../../../../../cli/commands/github/lapTrainRun.js";
import { err, ok, unwrapErr } from "../../../../../lib/result.js";
import { ARGS, BASE, type BatchDepsOptions, batchDeps, observe, sha } from "../../../../lapBatchFixture.js";
import { BRANCH, BUILD_PASSED, BUILD_RUNNING, RUN_URL, runAt, TESTED, trainApi } from "../../../../lapTrainFixture.js";

let homes: string[] = [];
afterEach(() => {
  for (const home of homes) {
    rmSync(home, { force: true, recursive: true });
  }
  homes = [];
});

/** The batch fakes over a fresh home this file removes after each test. */
function depsFor(options: BatchDepsOptions): GithubLapDeps {
  const home = mkdtempSync(join(tmpdir(), "sw-lap-train-"));
  homes.push(home);
  return batchDeps({ ...options, home });
}

const TRAIN = [...ARGS, "--train", "--land"];

describe("runGithubLap --train", () => {
  it("publishes the chain's last commit, dispatches one run, deletes the branch on its green, then lands every member", async () => {
    const observed = observe();
    const api = trainApi({ landing: observed.landing, standing: TESTED });
    const deps = depsFor({ observed, train: { api, publish: ok(undefined) } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(0);
    expect(observed.landing).toEqual([
      `publish ${BRANCH} at ${TESTED}`,
      `dispatch ci.yml on ${BRANCH} with base_sha ${BASE}`,
      `delete ${BRANCH} at ${TESTED}`,
      "hold #7",
      "merge #7 acknowledging none",
      "release #7",
      "hold #8",
      "merge #8 acknowledging base-moved",
      "release #8",
      "hold #9",
      "merge #9 acknowledging base-moved",
      "release #9",
    ]);
    expect(observed.ran).toEqual([]);
    expect(observed.posted).toEqual([]);
    expect(observed.out).toContain(`github lap: train waiting on build (${RUN_URL})`);
    expect(observed.out).toContain(
      `github lap: train green — all 1 required contexts ci.yml declares passed on ${TESTED.slice(0, 10)} (${RUN_URL})`,
    );
    expect(observed.disposed.at(-1)).toBe("lock");
  });

  it("lands nothing on a red run, posts nothing on any member, and still deletes the branch", async () => {
    const observed = observe();
    const failed: TrainJob = { conclusion: "failure", name: "build", status: "completed" };
    const finished = runAt({ conclusion: "failure", status: "completed" });
    const api = trainApi({ jobs: [[failed]], landing: observed.landing, runs: [finished], standing: TESTED });
    const deps = depsFor({ observed, train: { api, publish: ok(undefined) } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.landing).toEqual([
      `publish ${BRANCH} at ${TESTED}`,
      `dispatch ci.yml on ${BRANCH} with base_sha ${BASE}`,
      `delete ${BRANCH} at ${TESTED}`,
    ]);
    expect(observed.posted).toEqual([]);
    expect(observed.diagnostic).toContain(
      `github lap: train stopped, nothing landed — build concluded failure (${RUN_URL})`,
    );
  });

  it("cancels a run still going when a required job has already failed, says so beside the red, and lands nothing", async () => {
    const observed = observe();
    const failed: TrainJob = { conclusion: "failure", name: "build", status: "completed" };
    const api = trainApi({ jobs: [[failed]], landing: observed.landing, runs: [runAt({})], standing: TESTED });
    const deps = depsFor({ observed, train: { api, publish: ok(undefined) } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.landing).toEqual([
      `publish ${BRANCH} at ${TESTED}`,
      `dispatch ci.yml on ${BRANCH} with base_sha ${BASE}`,
      "cancel run 9",
      `delete ${BRANCH} at ${TESTED}`,
    ]);
    expect(observed.diagnostic).toEqual([
      `github lap: train stopped, nothing landed — build concluded failure (${RUN_URL})`,
      `github lap: train stopped, nothing landed — the run was cancelled, so it spends no more hosted minutes (${RUN_URL})`,
    ]);
  });

  it("keeps the red and says the run may still spend minutes when its cancel fails", async () => {
    const observed = observe();
    const failed: TrainJob = { conclusion: "failure", name: "build", status: "completed" };
    const api = trainApi({
      cancelRejected: "the cancel was rejected",
      jobs: [[failed]],
      landing: observed.landing,
      runs: [runAt({})],
      standing: TESTED,
    });
    const deps = depsFor({ observed, train: { api, publish: ok(undefined) } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.landing.filter((line) => line.startsWith("merge"))).toEqual([]);
    expect(observed.diagnostic).toEqual([
      `github lap: train stopped, nothing landed — build concluded failure (${RUN_URL})`,
      `github lap: train stopped, nothing landed — the run was not cancelled and may still spend hosted minutes — the cancel was rejected (${RUN_URL})`,
    ]);
  });

  it("refuses a base that requires no context before publishing anything", async () => {
    const observed = observe();
    const api = trainApi({ contexts: [], landing: observed.landing, standing: undefined });
    const deps = depsFor({ observed, train: { api, publish: ok(undefined) } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.landing).toEqual([]);
    expect(observed.diagnostic).toContain(
      "github lap: train refused, nothing published — main requires no context, so no run could prove it green",
    );
  });

  it("dispatches nothing when the publish fails, and deletes no branch the publish never made", async () => {
    const observed = observe();
    const api = trainApi({ landing: observed.landing, standing: undefined });
    const publish = err(LapErrors.refused({ reason: "the push was rejected" }));
    const deps = depsFor({ observed, train: { api, publish } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.landing).toEqual([`publish ${BRANCH} at ${TESTED}`]);
    expect(observed.diagnostic).toContain("github lap: train stopped, nothing landed — the push was rejected");
  });

  it("removes the branch when the push landed but the read after it failed, and dispatches nothing", async () => {
    const observed = observe();
    // The push wrote the branch at the tested commit; the publish still answers an error, as a failed read-back does.
    const api = trainApi({ landing: observed.landing, standing: TESTED });
    const publish = err(LapErrors.refused({ reason: "the remote could not be read after the push" }));
    const deps = depsFor({ observed, train: { api, publish } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.landing).toEqual([`publish ${BRANCH} at ${TESTED}`, `delete ${BRANCH} at ${TESTED}`]);
    expect(observed.out).toContain(`github lap: deleted ${BRANCH}`);
    expect(observed.diagnostic).toEqual([
      "github lap: train stopped, nothing landed — the remote could not be read after the push",
    ]);
  });

  it("leaves and names a branch at another commit when the publish refused it", async () => {
    const observed = observe();
    const elsewhere = "c".repeat(40);
    const api = trainApi({ landing: observed.landing, standing: elsewhere });
    const publish = err(LapErrors.refused({ reason: `${BRANCH} already exists at ${elsewhere}` }));
    const deps = depsFor({ observed, train: { api, publish } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.landing).toEqual([`publish ${BRANCH} at ${TESTED}`]);
    expect(observed.diagnostic).toEqual([
      `github lap: train stopped, nothing landed — ${BRANCH} already exists at ${elsewhere}`,
      `github lap: train branch — ${BRANCH} now points at ${elsewhere}, not the tested ${TESTED}, so it was left standing`,
    ]);
  });

  it("lands nothing on a green run when the branch's delete fails, and names the branch", async () => {
    const observed = observe();
    const api = trainApi({ deleteRejected: "the delete was rejected", landing: observed.landing, standing: TESTED });
    const deps = depsFor({ observed, train: { api, publish: ok(undefined) } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.landing).toEqual([
      `publish ${BRANCH} at ${TESTED}`,
      `dispatch ci.yml on ${BRANCH} with base_sha ${BASE}`,
      `delete ${BRANCH} at ${TESTED}`,
    ]);
    expect(observed.diagnostic).toEqual([
      `github lap: train stopped, nothing landed — the train branch was not removed, so nothing lands: ${BRANCH} was not deleted — the delete was rejected`,
    ]);
  });

  it("lands nothing on a green run when the base began requiring a context the run was not judged on", async () => {
    const observed = observe();
    const api = trainApi({ contextsLater: ["build", "security"], landing: observed.landing, standing: TESTED });
    const deps = depsFor({ observed, train: { api, publish: ok(undefined) } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.landing).toEqual([
      `publish ${BRANCH} at ${TESTED}`,
      `dispatch ci.yml on ${BRANCH} with base_sha ${BASE}`,
      `delete ${BRANCH} at ${TESTED}`,
    ]);
    expect(observed.diagnostic).toEqual([
      "github lap: train stopped, nothing landed — main now requires security, which the run was not judged on",
    ]);
  });

  it("still lands when the base's required set only shrank while the run was judged", async () => {
    const observed = observe();
    const api = trainApi({
      contexts: ["build", "lint"],
      contextsLater: ["build"],
      jobs: [[BUILD_PASSED, { conclusion: "success", name: "lint", status: "completed" }]],
      landing: observed.landing,
      standing: TESTED,
    });
    const workflow = ok("jobs:\n  build:\n    runs-on: x\n  lint:\n    runs-on: x\n");
    const deps = depsFor({ observed, train: { api, publish: ok(undefined), workflow } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(0);
    expect(observed.landing.filter((line) => line.startsWith("merge"))).toEqual([
      "merge #7 acknowledging none",
      "merge #8 acknowledging base-moved",
      "merge #9 acknowledging base-moved",
    ]);
  });

  it("lands nothing when the train branch moved off the tested commit, and leaves it standing", async () => {
    const observed = observe();
    const elsewhere = sha({ tag: "moved" });
    const api = trainApi({ landing: observed.landing, standing: elsewhere });
    const deps = depsFor({ observed, train: { api, publish: ok(undefined) } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.landing).toEqual([
      `publish ${BRANCH} at ${TESTED}`,
      `dispatch ci.yml on ${BRANCH} with base_sha ${BASE}`,
    ]);
    expect(observed.diagnostic).toEqual([
      `github lap: train stopped, nothing landed — the train branch was not removed, so nothing lands: ${BRANCH} now points at ${elsewhere}, not the tested ${TESTED}, so it was left standing`,
    ]);
  });

  it("lands nothing when the run is still unfinished past its deadline, and cancels it", async () => {
    const observed = observe();
    const api = trainApi({ jobs: [[BUILD_RUNNING]], landing: observed.landing, runs: [runAt({})], standing: TESTED });
    const base = depsFor({ observed, train: { api, publish: ok(undefined) } });
    // The clock stands still through the preflight, which keeps its own deadline, and moves a minute past half the
    // train's deadline a read once the run is dispatched, so the train's second wait is past it.
    const step = TRAIN_RUN_TIMEOUT_MS / 2 + 60_000;
    let reads = 0;
    const deps: GithubLapDeps = {
      ...base,
      now: () => {
        if (observed.landing.some((line) => line.startsWith("dispatch"))) {
          reads += 1;
        }
        return new Date(Date.UTC(2026, 10, 11, 3) + reads * step);
      },
    };
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.landing.filter((line) => line.startsWith("merge"))).toEqual([]);
    expect(observed.diagnostic).toEqual([
      `github lap: train stopped, nothing landed — still waiting on build (${RUN_URL}) after 60 minutes, so nothing lands`,
      `github lap: train stopped, nothing landed — the run was cancelled, so it spends no more hosted minutes (${RUN_URL})`,
    ]);
    expect(observed.landing.slice(-2)).toEqual(["cancel run 9", `delete ${BRANCH} at ${TESTED}`]);
  });

  it("lands nothing when someone re-ran the run green, reading jobs for the dispatched attempt only", async () => {
    const observed = observe();
    const jobAttempts: number[] = [];
    const api = trainApi({
      jobAttempts,
      jobs: [[BUILD_RUNNING], [BUILD_PASSED]],
      landing: observed.landing,
      runs: [runAt({}), runAt({ conclusion: "success", runAttempt: 2, status: "completed" })],
      standing: TESTED,
    });
    const deps = depsFor({ observed, train: { api, publish: ok(undefined) } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.landing).toEqual([
      `publish ${BRANCH} at ${TESTED}`,
      `dispatch ci.yml on ${BRANCH} with base_sha ${BASE}`,
      `delete ${BRANCH} at ${TESTED}`,
    ]);
    expect(jobAttempts).toEqual([1, 1]);
    expect(observed.diagnostic).toEqual([
      `github lap: train stopped, nothing landed — the run is on attempt 2, so it was re-run after the train dispatched it, and only attempt 1 is the train's own (${RUN_URL})`,
    ]);
  });

  it("waits out a run still going whose required jobs all passed so far, and lands nothing when a later job fails", async () => {
    const observed = observe();
    const lateBuild: TrainJob = { conclusion: "failure", name: "build", status: "completed" };
    const api = trainApi({
      jobs: [[BUILD_PASSED], [BUILD_PASSED], [BUILD_PASSED, lateBuild]],
      landing: observed.landing,
      runs: [runAt({}), runAt({}), runAt({ conclusion: "failure", status: "completed" })],
      standing: TESTED,
    });
    const deps = depsFor({ observed, train: { api, publish: ok(undefined) } });
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(observed.out).toContain(
      `github lap: train every required context passed so far, waiting on the run to complete (${RUN_URL})`,
    );
    expect(observed.landing).toEqual([
      `publish ${BRANCH} at ${TESTED}`,
      `dispatch ci.yml on ${BRANCH} with base_sha ${BASE}`,
      `delete ${BRANCH} at ${TESTED}`,
    ]);
    expect(observed.diagnostic).toEqual([
      `github lap: train stopped, nothing landed — two jobs in the run are named build, so neither can stand for it (${RUN_URL})`,
    ]);
  });

  it("deletes the published branch when a stop signal drains the lap mid-run, before anything lands", async () => {
    const observed = observe();
    const api = trainApi({ landing: observed.landing, standing: TESTED });
    const cleanup = createLapCleanupRegistry();
    const base = withLapCleanup({ cleanup, deps: depsFor({ observed, train: { api, publish: ok(undefined) } }) });
    let drained: readonly string[] | undefined;
    const deps: GithubLapDeps = {
      ...base,
      wait: async (input) => {
        if (drained === undefined && observed.landing.some((line) => line.startsWith("dispatch"))) {
          drained = await cleanup.drain();
        }
        return base.wait(input);
      },
    };
    await runGithubLap({ deps, rest: TRAIN });
    expect(drained).toEqual([]);
    expect(observed.landing.slice(0, 3)).toEqual([
      `publish ${BRANCH} at ${TESTED}`,
      `dispatch ci.yml on ${BRANCH} with base_sha ${BASE}`,
      `delete ${BRANCH} at ${TESTED}`,
    ]);
    expect(observed.landing.filter((line) => line.startsWith("delete"))).toEqual([`delete ${BRANCH} at ${TESTED}`]);
  });

  it("names a train branch that moved when a stop signal drains the lap, and leaves it standing", async () => {
    const observed = observe();
    const elsewhere = sha({ tag: "moved" });
    const api = trainApi({ landing: observed.landing, standing: elsewhere });
    const cleanup = createLapCleanupRegistry();
    const base = withLapCleanup({ cleanup, deps: depsFor({ observed, train: { api, publish: ok(undefined) } }) });
    let drained: readonly string[] | undefined;
    const deps: GithubLapDeps = {
      ...base,
      wait: async (input) => {
        if (drained === undefined && observed.landing.some((line) => line.startsWith("dispatch"))) {
          drained = await cleanup.drain();
        }
        return base.wait(input);
      },
    };
    expect(await runGithubLap({ deps, rest: TRAIN })).toBe(1);
    expect(drained).toEqual([
      `the train branch ${BRANCH}: ${BRANCH} now points at ${elsewhere}, not the tested ${TESTED}, so it was left standing`,
    ]);
    expect(observed.landing.filter((line) => line.startsWith("delete") || line.startsWith("merge"))).toEqual([]);
  });

  it("publishes no train branch once a stop signal is draining the lap", async () => {
    const observed = observe();
    const api = trainApi({ landing: observed.landing, standing: undefined });
    const cleanup = createLapCleanupRegistry();
    const deps = withLapCleanup({ cleanup, deps: depsFor({ observed, train: { api, publish: ok(undefined) } }) });
    await cleanup.drain();
    expect(unwrapErr(await deps.publishTrain({ branch: BRANCH, sha: TESTED })).message).toContain(
      "the lap is stopping on a signal",
    );
    expect(observed.landing).toEqual([]);
  });

  it("prints the train's plan on a dry run, and publishes nothing", async () => {
    const observed = observe();
    const api = trainApi({ landing: observed.landing, standing: undefined });
    const deps = depsFor({ observed, train: { api, publish: ok(undefined) } });
    expect(await runGithubLap({ deps, rest: [...ARGS, "--train", "--dry-run"] })).toBe(0);
    expect(observed.landing).toEqual([]);
    expect(observed.out).toContain(`github lap: train would publish ${TESTED.slice(0, 10)} on ${BRANCH}`);
  });
});
