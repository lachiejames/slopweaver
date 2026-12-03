/**
 * The hosted train's pure decisions: what `--train` asks of the rest of a lap invocation, the branch its last commit
 * is published on, and the verdict over the one run its dispatch created. Every case is one call over plain values.
 */
import { describe, expect, it } from "vitest";

import { parseGithubLapArgs } from "../../../../../cli/commands/github/lapCore.js";
import {
  lapTrainProblems,
  type TrainJob,
  type TrainRun,
  trainBranch,
  trainDoorRequest,
  trainVerdict,
} from "../../../../../cli/commands/github/lapTrainCore.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";

const TESTED = "a".repeat(40);
const URL = "https://github.com/acme/widgets/actions/runs/7";
const REQUIRED = ["build", "integration"];

const RUN: TrainRun = {
  event: "workflow_dispatch",
  headSha: TESTED,
  htmlUrl: URL,
  runAttempt: 1,
  status: "in_progress",
};
const DONE: TrainRun = { ...RUN, status: "completed" };

const passed = ({ name }: { name: string }): TrainJob => ({ conclusion: "success", name, status: "completed" });
const running = ({ name }: { name: string }): TrainJob => ({ conclusion: null, name, status: "in_progress" });

describe("parseGithubLapArgs --train", () => {
  const ONE = ["--repo", "o/r", "--number", "7", "--train"];

  it("lands even a one-member train through the batch path", () => {
    const args = unwrap(parseGithubLapArgs({ rest: [...ONE, "--land"] }));
    expect([args.train, args.batch, args.memberLoop]).toEqual([true, [7], []]);
  });

  it("takes a one-member train's own codex-loop-incomplete, as the batch path's merge reads it", () => {
    expect(
      unwrap(parseGithubLapArgs({ rest: [...ONE, "--land", "--codex-loop-incomplete", "7=capped: r2-01 left"] }))
        .memberLoop,
    ).toEqual([{ number: 7, reason: "capped: r2-01 left" }]);
  });

  it("accepts a dry run without --land, since it lands nothing", () => {
    expect(unwrap(parseGithubLapArgs({ rest: [...ONE, "--dry-run"] })).dryRun).toBe(true);
  });

  it("refuses a train that would not land, one landing on an earned lap, and a single --acknowledge", () => {
    expect(unwrapErr(parseGithubLapArgs({ rest: ONE }))).toEqual([
      "--train lands what its hosted run proves, so it needs --land, or --dry-run to print the plan",
    ]);
    expect(unwrapErr(parseGithubLapArgs({ rest: [...ONE, "--land-only"] }))).toEqual([
      "--train and --land-only contradict each other: --land-only lands on a lap already earned, and a train earns its own hosted run",
    ]);
    expect(unwrapErr(parseGithubLapArgs({ rest: [...ONE, "--land", "--acknowledge", "x", "--reason", "y"] }))).toEqual([
      "--train lands even one member through the batch path, whose merge takes --codex-loop-incomplete <n>=<reason>, never --acknowledge",
    ]);
  });

  it("adds nothing when --train is absent", () => {
    expect(
      lapTrainProblems({
        acknowledged: true,
        dryRun: false,
        land: false,
        landOnly: true,
        memberCount: 1,
        train: false,
      }),
    ).toEqual([]);
  });
});

describe("trainBranch", () => {
  it("names the branch by the full tested commit", () => {
    expect(trainBranch({ tested: TESTED })).toBe(`train/${TESTED}`);
  });
});

describe("trainDoorRequest", () => {
  it("names the repository, branch, tested commit, base tip and workflow in one artifact", () => {
    const base = "b".repeat(40);
    const request = trainDoorRequest({
      baseTip: base,
      branch: `train/${TESTED}`,
      home: "/home",
      owner: "acme",
      repo: "widgets",
      tested: TESTED,
    });
    expect(request).toEqual({
      action: { kind: "verb", noun: "github", verb: "lap" },
      artifact: { id: `acme/widgets:train/${TESTED}@${TESTED} over ${base} via ci.yml` },
      meta: { createsWorkItem: false, effect: "external-write", home: "/home", requiresApproval: false },
    });
  });
});

describe("trainVerdict", () => {
  it("is green only when every required context is a successful job of this run", () => {
    expect(
      trainVerdict({
        expectedSha: TESTED,
        jobs: [passed({ name: "build" }), passed({ name: "integration" }), running({ name: "ci-timing" })],
        jobsTruncated: false,
        requiredContexts: REQUIRED,
        run: DONE,
      }),
    ).toEqual({ kind: "green", line: `all 2 required contexts ci.yml declares passed on aaaaaaaaaa (${URL})` });
  });

  it("waits on a run still in progress even when every required job it lists so far passed", () => {
    expect(
      trainVerdict({
        expectedSha: TESTED,
        jobs: [passed({ name: "build" }), passed({ name: "integration" }), running({ name: "ci-timing" })],
        jobsTruncated: false,
        requiredContexts: REQUIRED,
        run: RUN,
      }),
    ).toEqual({
      kind: "waiting",
      line: `every required context passed so far, waiting on the run to complete (${URL})`,
    });
  });

  it("waits while the run is in progress and the aggregate job does not exist yet", () => {
    expect(
      trainVerdict({
        expectedSha: TESTED,
        jobs: [passed({ name: "integration" })],
        jobsTruncated: false,
        requiredContexts: REQUIRED,
        run: RUN,
      }),
    ).toEqual({ kind: "waiting", line: `waiting on build (${URL})` });
  });

  it("waits on a required job that is still running", () => {
    expect(
      trainVerdict({
        expectedSha: TESTED,
        jobs: [running({ name: "build" }), passed({ name: "integration" })],
        jobsTruncated: false,
        requiredContexts: REQUIRED,
        run: RUN,
      }),
    ).toEqual({ kind: "waiting", line: `waiting on build (${URL})` });
  });

  it("is red once the run completed without a required job", () => {
    expect(
      trainVerdict({
        expectedSha: TESTED,
        jobs: [passed({ name: "build" })],
        jobsTruncated: false,
        requiredContexts: REQUIRED,
        run: DONE,
      }),
    ).toEqual({ kind: "red", lines: [`the run completed with no integration job (${URL})`] });
  });

  it("is red at once when a required job fails, even while others still run", () => {
    expect(
      trainVerdict({
        expectedSha: TESTED,
        jobs: [running({ name: "build" }), { conclusion: "failure", name: "integration", status: "completed" }],
        jobsTruncated: false,
        requiredContexts: REQUIRED,
        run: RUN,
      }),
    ).toEqual({ kind: "red", lines: [`integration concluded failure (${URL})`] });
  });

  it("reads cancelled, timed out and skipped as red, never as a pass", () => {
    expect(
      trainVerdict({
        expectedSha: TESTED,
        jobs: [
          { conclusion: "cancelled", name: "build", status: "completed" },
          { conclusion: "timed_out", name: "integration", status: "completed" },
          { conclusion: "skipped", name: "lint", status: "completed" },
        ],
        jobsTruncated: false,
        requiredContexts: ["build", "integration", "lint"],
        run: DONE,
      }),
    ).toEqual({
      kind: "red",
      lines: [
        `build concluded cancelled (${URL})`,
        `integration concluded timed_out (${URL})`,
        `lint concluded skipped (${URL})`,
      ],
    });
  });

  it("refuses two jobs carrying one required name, picking no winner", () => {
    expect(
      trainVerdict({
        expectedSha: TESTED,
        jobs: [passed({ name: "build" }), passed({ name: "build" }), passed({ name: "integration" })],
        jobsTruncated: false,
        requiredContexts: REQUIRED,
        run: DONE,
      }),
    ).toEqual({ kind: "red", lines: [`two jobs in the run are named build, so neither can stand for it (${URL})`] });
  });

  it("refuses an empty required set rather than reading it as a vacuous green", () => {
    expect(
      trainVerdict({ expectedSha: TESTED, jobs: [], jobsTruncated: false, requiredContexts: [], run: DONE }),
    ).toEqual({
      kind: "red",
      lines: [`the base branch requires no context that could be read, and an empty set is never a green (${URL})`],
    });
  });

  it("refuses a run of another event, another head, or a cut-short job list, naming every one", () => {
    const other = "b".repeat(40);
    expect(
      trainVerdict({
        expectedSha: TESTED,
        jobs: [passed({ name: "build" }), passed({ name: "integration" })],
        jobsTruncated: true,
        requiredContexts: REQUIRED,
        run: { ...DONE, event: "push", headSha: other },
      }),
    ).toEqual({
      kind: "red",
      lines: [
        `the run was started by push, not workflow_dispatch (${URL})`,
        `the run tested ${other}, not the train's ${TESTED} (${URL})`,
        `the run's job list was cut short, so a required job could be missing from it (${URL})`,
      ],
    });
  });

  it("refuses a run someone re-ran green, since only the attempt the dispatch started is the train's", () => {
    expect(
      trainVerdict({
        expectedSha: TESTED,
        jobs: [passed({ name: "build" }), passed({ name: "integration" })],
        jobsTruncated: false,
        requiredContexts: REQUIRED,
        run: { ...DONE, runAttempt: 2 },
      }),
    ).toEqual({
      kind: "red",
      lines: [
        `the run is on attempt 2, so it was re-run after the train dispatched it, and only attempt 1 is the train's own (${URL})`,
      ],
    });
  });

  it("refuses a run whose attempt GitHub did not report, since a re-run cannot be told from it", () => {
    expect(
      trainVerdict({
        expectedSha: TESTED,
        jobs: [passed({ name: "build" }), passed({ name: "integration" })],
        jobsTruncated: false,
        requiredContexts: REQUIRED,
        run: { ...DONE, runAttempt: undefined },
      }),
    ).toEqual({
      kind: "red",
      lines: [
        `GitHub did not say which attempt the run is on, so a re-run cannot be told from the train's own (${URL})`,
      ],
    });
  });
});
