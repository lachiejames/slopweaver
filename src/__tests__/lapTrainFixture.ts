/**
 * A scripted train surface for `github lap --train` tests over the batch fixture: the dispatched run and its jobs
 * answer one scripted read after another, the branch stands until a delete removes it, and each member's checks read
 * answers what the test scripts. Every write, and every member read, is logged into `landing` beside the batch's own.
 */

import { runGithubLap } from "../cli/commands/github/lapRun.js";
import type { TrainJob } from "../cli/commands/github/lapTrainCore.js";
import type { WorkflowRunState } from "../corpus/github/workflowRuns.js";
import { toIngestError } from "../lib/ingestError.js";
import { errAsync, ok, okAsync } from "../lib/result.js";
import type { GithubChecksSnapshot } from "../live/github/checks.js";
import type { GithubCheck } from "../live/github/checksDedupe.js";
import type { GithubTrainApi } from "../outbound/github/lapTrainApi.js";
import { ARGS, batchDeps, HEADS, observe, sha } from "./lapBatchFixture.js";

/** The simulated chain's last commit, which the batch fixture names after its last member. */
export const TESTED = sha({ tag: "s9" });
export const BRANCH = `train/${TESTED}`;
export const RUN_URL = "https://github.com/o/r/actions/runs/9";

/**
 * One read of the dispatched run, `over` replacing any field.
 *
 * @returns an in-progress first attempt of the train's dispatch on the tested commit, as overridden
 */
export function runAt(over: Partial<WorkflowRunState>): WorkflowRunState {
  return {
    conclusion: null,
    event: "workflow_dispatch",
    headSha: TESTED,
    htmlUrl: RUN_URL,
    id: 9,
    name: "ci",
    runAttempt: 1,
    status: "in_progress",
    workflowId: 42,
    ...over,
  };
}

export const BUILD_RUNNING: TrainJob = { conclusion: null, name: "build", status: "in_progress" };
export const BUILD_PASSED: TrainJob = { conclusion: "success", name: "build", status: "completed" };

/**
 * A train surface whose run and jobs answer one scripted read after another, the last repeating, and whose branch
 * stands at `standing` until a delete removes it. Each write is logged into `landing`, beside the batch's own.
 *
 * @returns the scripted surface
 */
export function trainApi({
  landing,
  contexts = ["build"],
  runs = [runAt({}), runAt({ conclusion: "success", status: "completed" })],
  jobs = [[BUILD_RUNNING], [BUILD_PASSED]],
  standing,
  deleteRejected,
  contextsLater,
  cancelRejected,
  jobAttempts = [],
  memberChecks = () =>
    errAsync(toIngestError({ error: new Error("no member checks scripted"), operation: "memberChecks" })),
}: {
  landing: string[];
  /** What each member's checks read answers; absent, every read fails, so a train that reads one is red. */
  memberChecks?: GithubTrainApi["memberChecks"];
  /** Every attempt number a jobs read named, in order. */
  jobAttempts?: number[];
  /** When set, the cancel fails with this message and the run keeps answering as scripted. */
  cancelRejected?: string;
  contexts?: readonly string[];
  /** When set, every read of the required contexts after the first answers this set instead. */
  contextsLater?: readonly string[];
  runs?: readonly WorkflowRunState[];
  jobs?: readonly (readonly TrainJob[])[];
  /** Where the train branch stands when cleanup reads it; absent, the branch was never made. */
  standing: string | undefined;
  /** When set, the delete fails with this message and the branch stays where it stood. */
  deleteRejected?: string;
}): GithubTrainApi {
  return {
    ...branchSurface({ deleteRejected, landing, standing }),
    ...runSurface({ cancelRejected, landing, runs }),
    ...jobsSurface({ jobAttempts, jobs }),
    ...contextsSurface({ contexts, contextsLater }),
    dispatch: ({ workflow, ref, inputs }) => {
      landing.push(`dispatch ${workflow} on ${ref} with base_sha ${String(inputs["base_sha"])}`);
      return okAsync({ htmlUrl: RUN_URL, runId: 9 });
    },
    memberChecks: (args) => {
      landing.push(`read checks #${String(args.number)}`);
      return memberChecks(args);
    },
  };
}

/** The train branch: standing at `standing` until a delete removes it, or left where it stood when the delete fails. */
function branchSurface({
  landing,
  standing,
  deleteRejected,
}: {
  landing: string[];
  standing: string | undefined;
  deleteRejected: string | undefined;
}): Pick<GithubTrainApi, "branchTip" | "deleteBranchAtTip"> {
  let tip = standing;
  return {
    branchTip: () => okAsync(tip),
    deleteBranchAtTip: ({ branch, tip: at }) => {
      landing.push(`delete ${branch} at ${at}`);
      if (deleteRejected !== undefined) {
        return errAsync(toIngestError({ error: new Error(deleteRejected), operation: "deleteBranchAtTip" }));
      }
      tip = undefined;
      return okAsync(undefined);
    },
  };
}

/** The dispatched run: one scripted read after another, the last repeating, until a cancel that succeeds ends it. */
function runSurface({
  landing,
  runs,
  cancelRejected,
}: {
  landing: string[];
  runs: readonly WorkflowRunState[];
  cancelRejected: string | undefined;
}): Pick<GithubTrainApi, "cancelRun" | "run"> {
  let runReads = 0;
  let cancelled = false;
  return {
    cancelRun: ({ runId }) => {
      landing.push(`cancel run ${String(runId)}`);
      if (cancelRejected !== undefined) {
        return errAsync(toIngestError({ error: new Error(cancelRejected), operation: "cancelRun" }));
      }
      cancelled = true;
      return okAsync(undefined);
    },
    run: () => {
      if (cancelled) {
        return okAsync(runAt({ conclusion: "cancelled", status: "completed" }));
      }
      const read = runs[Math.min(runReads, runs.length - 1)]!;
      runReads += 1;
      return okAsync(read);
    },
  };
}

/** The run's jobs: one scripted page after another, the last repeating, each attempt it was asked for logged. */
function jobsSurface({
  jobs,
  jobAttempts,
}: {
  jobs: readonly (readonly TrainJob[])[];
  jobAttempts: number[];
}): Pick<GithubTrainApi, "jobs"> {
  let jobReads = 0;
  return {
    jobs: ({ attempt }) => {
      jobAttempts.push(attempt);
      const page = jobs[Math.min(jobReads, jobs.length - 1)]!;
      jobReads += 1;
      return okAsync({ jobs: page, truncated: false });
    },
  };
}

/** The base's required contexts: `contexts` on the first read, and `contextsLater`, when set, on every read after. */
function contextsSurface({
  contexts,
  contextsLater,
}: {
  contexts: readonly string[];
  contextsLater: readonly string[] | undefined;
}): Pick<GithubTrainApi, "requiredContexts"> {
  let contextReads = 0;
  return {
    requiredContexts: ({ branch }) => {
      contextReads += 1;
      let answered = contexts;
      if (contextReads > 1 && contextsLater !== undefined) {
        answered = contextsLater;
      }
      return okAsync({ branch, contexts: answered, requiresCodeOwnerReviews: false });
    },
  };
}

/** A member's `dev-gate` check run that completed and concluded success. */
export const DEV_GATE_PASSED: GithubCheck = {
  conclusion: "SUCCESS",
  kind: "check-run",
  name: "dev-gate",
  state: "passed",
  url: undefined,
};

/**
 * A member checks read answering each member's own head carrying `checks`, or `odd`'s checks for member `at`.
 *
 * @returns the scripted read
 */
export function checksRead({
  checks,
  at,
  odd = [],
}: {
  checks: readonly GithubCheck[];
  at?: number;
  odd?: readonly GithubCheck[];
}): GithubTrainApi["memberChecks"] {
  return ({ number }) => {
    const snapshot: GithubChecksSnapshot = {
      baseRef: "main",
      checks: number === at ? odd : checks,
      headSha: HEADS[number]!,
      mergeable: "MERGEABLE",
      residue: [],
      rollupState: "SUCCESS",
      supersededChecks: [],
      truncated: false,
    };
    return okAsync(snapshot);
  };
}

/**
 * A member checks read answering every head `dev-gate` passed, except member `at`'s second read, which answers
 * `second` — a re-run on its unchanged head between the read before the first merge and the read before its own.
 *
 * @returns the scripted read
 */
export function rerunBetweenReads({ at, second }: { at: number; second: GithubCheck }): GithubTrainApi["memberChecks"] {
  const seen: number[] = [];
  return (args) => {
    seen.push(args.number);
    const count = seen.filter((number) => number === args.number).length;
    if (count === 2) {
      return checksRead({ at, checks: [DEV_GATE_PASSED], odd: [second] })(args);
    }
    return checksRead({ checks: [DEV_GATE_PASSED] })(args);
  };
}

/** Everything a train over the batch fixture logs before its first member read is judged, in order. */
export const BEFORE_MEMBERS = [
  `publish ${BRANCH} at ${TESTED}`,
  `dispatch ci.yml on ${BRANCH} with base_sha ${"base".padEnd(40, "0")}`,
  `delete ${BRANCH} at ${TESTED}`,
  "read checks #7",
  "read checks #8",
  "read checks #9",
];

/** What one train over the batch fixture did. */
export interface MemberTrainRun {
  readonly code: number;
  readonly landing: readonly string[];
  readonly out: readonly string[];
  readonly diagnostic: readonly string[];
}

/**
 * Run `--train --land` over the batch fixture under `home`, its base requiring `contexts` and `ci.yml` declaring
 * `build` only, each member's checks read through `memberChecks`.
 *
 * @param home a state home the caller made and removes
 * @returns the exit code and everything the train logged and printed
 */
export async function runMemberTrain({
  home,
  memberChecks,
  contexts = ["build", "dev-gate"],
}: {
  home: string;
  memberChecks: GithubTrainApi["memberChecks"];
  contexts?: readonly string[];
}): Promise<MemberTrainRun> {
  const observed = observe();
  const api = trainApi({ contexts, landing: observed.landing, memberChecks, standing: TESTED });
  const deps = batchDeps({ home, observed, train: { api, publish: ok(undefined) } });
  const code = await runGithubLap({ deps, rest: [...ARGS, "--train", "--land"] });
  return { code, diagnostic: observed.diagnostic, landing: observed.landing, out: observed.out };
}
