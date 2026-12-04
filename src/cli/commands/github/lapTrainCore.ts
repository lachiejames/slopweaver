/**
 * What `slopweaver github lap --train` decides, as pure functions: what the flag asks of the rest of the invocation,
 * the name of the branch the train's last commit is published on, and whether the one hosted run dispatched on it is
 * green, red or still going.
 *
 * ## Why the verdict reads one run, and never a commit's checks
 *
 * The train's last commit can be published again by a later invocation, and a commit's check list is the union of
 * every run ever started on it. So the verdict reads the run the dispatch created and nothing else: its event must be
 * `workflow_dispatch`, its head must be exactly the tested commit, and every context the base branch requires that the
 * workflow declares must be a job of THAT run that concluded `success`. An older run's green on the same commit is
 * never this run's. A required context the workflow declares no job for is never this run's to show, and is judged
 * on each member's own head instead (`./lapTrainSplit.ts`).
 *
 * ## Why only the first attempt is the train's
 *
 * Anyone with write access can re-run a run, and a re-run is a later attempt of the same run id, on the same head,
 * started by the same event. So the run id alone does not say whose result a green is. The dispatch starts attempt 1,
 * the jobs are read for attempt 1 only, and a run read on any other attempt, or naming none, is red: a train that
 * went red and was re-run green by someone else never lands.
 *
 * ## Why a missing context waits until the run completes, and then fails
 *
 * `build` aggregates the lanes through `needs`, and GitHub creates its job only once those finish, so a run in
 * progress is missing it by construction. Once the run completes, a required context it never created is red: a job
 * skipped by an `if:` still reports, so absent means the workflow no longer runs it.
 *
 * ## Why green waits for the run itself, read before its jobs
 *
 * A run still going can create a job later, one named like a required context that already passed included, so a
 * job list read mid-run is never final. Green therefore needs the run to read `completed`, and the run is read BEFORE
 * the jobs it is judged with: once the first attempt has completed it creates no job, so a list read after that is
 * the whole of it. Read the other way round, the run could complete, and create a job, between the two reads.
 */
import type { DoorRequest } from "../../../admit/types.js";
import type { WorkflowJobState, WorkflowRunState } from "../../../corpus/github/workflowRuns.js";
import { MEMBER_LOOP_FLAG } from "./lapBatchArgs.js";

/** One job of the dispatched run, as the jobs listing reports it. */
export type TrainJob = WorkflowJobState;

/** The fields of the dispatched run the verdict reads, as the workflow-run read returns them. */
export type TrainRun = Pick<WorkflowRunState, "event" | "headSha" | "htmlUrl" | "runAttempt" | "status">;

/** The one attempt of the dispatched run that is the train's own: the attempt the dispatch itself started. */
export const TRAIN_ATTEMPT = 1;

/** The train run's verdict: keep waiting, land, or land nothing and say every reason. */
export type TrainVerdict =
  | { readonly kind: "waiting"; readonly line: string }
  | { readonly kind: "green"; readonly line: string }
  | { readonly kind: "red"; readonly lines: readonly string[] };

/** The prefix every train branch carries, so a train branch is recognisable and never a member's own. */
const TRAIN_BRANCH_PREFIX = "train/";

/** The event a train run must have been started by. */
const TRAIN_EVENT = "workflow_dispatch";

/** The workflow a train dispatches: the one whose jobs are the contexts the base requires. */
export const TRAIN_WORKFLOW = "ci.yml";

/**
 * The door request for each of a train's four writes: publishing its branch, dispatching its run, cancelling that run
 * when it is red or overdue while still going, and deleting the branch again. One artifact names all of it, so the door ledger says which commit went to which branch, over which
 * base, through which workflow.
 *
 * @param home the state home the door ledger is kept in
 * @param branch the train branch, `train/<tested>`
 * @param tested the full sha of the simulated chain's last commit
 * @param baseTip the base tip the chain was simulated over, sent to the run as `base_sha`
 * @returns the request the door admits or refuses
 */
export function trainDoorRequest({
  owner,
  repo,
  home,
  branch,
  tested,
  baseTip,
}: {
  owner: string;
  repo: string;
  home: string;
  branch: string;
  tested: string;
  baseTip: string;
}): DoorRequest {
  return {
    action: { kind: "verb", noun: "github", verb: "lap" },
    artifact: { id: `${owner}/${repo}:${branch}@${tested} over ${baseTip} via ${TRAIN_WORKFLOW}` },
    meta: { createsWorkItem: false, effect: "external-write", home, requiresApproval: false },
  };
}

/**
 * Every usage problem `--train` adds to a lap invocation. A train lands what its hosted run proved, so it needs
 * `--land` unless it is a dry run; `--land-only` lands on a lap already earned, and a train earns its own; and a
 * train lands every member, one member included, through the batch path, whose merges take a member's
 * `--codex-loop-incomplete <n>=<reason>` and never `--acknowledge` (more than one member is already refused by the
 * batch's own rule, so this names only the one-member case).
 *
 * @param train whether `--train` was passed
 * @param acknowledged whether `--acknowledge` or `--reason` was given text
 * @param memberCount how many pull requests `--number` named
 * @returns one line per problem, empty when `--train` is absent or sound
 */
export function lapTrainProblems({
  train,
  land,
  landOnly,
  dryRun,
  acknowledged,
  memberCount,
}: {
  train: boolean;
  land: boolean;
  landOnly: boolean;
  dryRun: boolean;
  acknowledged: boolean;
  memberCount: number;
}): readonly string[] {
  if (!train) {
    return [];
  }
  const problems: string[] = [];
  if (landOnly) {
    problems.push(
      "--train and --land-only contradict each other: --land-only lands on a lap already earned, and a train earns its own hosted run",
    );
  } else if (!land && !dryRun) {
    problems.push("--train lands what its hosted run proves, so it needs --land, or --dry-run to print the plan");
  }
  if (acknowledged && memberCount < 2) {
    problems.push(
      `--train lands even one member through the batch path, whose merge takes --${MEMBER_LOOP_FLAG} <n>=<reason>, never --acknowledge`,
    );
  }
  return problems;
}

/**
 * The branch a train's last commit is published on, named by the full commit so two trains never share one.
 *
 * @param tested the full sha of the simulated chain's last commit
 * @returns `train/<tested>`
 */
export function trainBranch({ tested }: { tested: string }): string {
  return `${TRAIN_BRANCH_PREFIX}${tested}`;
}

/**
 * Every reason the run cannot stand for the tested commit whatever its jobs say: an empty required set, another
 * event, another head, another attempt than the one the dispatch started, or a job list that was cut short.
 *
 * @returns one line per reason, empty when the run is the train's own
 */
function runIdentityProblems({
  expectedSha,
  requiredContexts,
  run,
  jobsTruncated,
}: {
  expectedSha: string;
  requiredContexts: readonly string[];
  run: TrainRun;
  jobsTruncated: boolean;
}): readonly string[] {
  const problems: string[] = [];
  if (requiredContexts.length === 0) {
    problems.push("the base branch requires no context that could be read, and an empty set is never a green");
  }
  if (run.event !== TRAIN_EVENT) {
    problems.push(`the run was started by ${run.event}, not ${TRAIN_EVENT}`);
  }
  if (run.headSha !== expectedSha) {
    problems.push(`the run tested ${run.headSha}, not the train's ${expectedSha}`);
  }
  if (run.runAttempt === undefined) {
    problems.push("GitHub did not say which attempt the run is on, so a re-run cannot be told from the train's own");
  } else if (run.runAttempt !== TRAIN_ATTEMPT) {
    problems.push(
      `the run is on attempt ${String(run.runAttempt)}, so it was re-run after the train dispatched it, and only attempt ${String(TRAIN_ATTEMPT)} is the train's own`,
    );
  }
  if (jobsTruncated) {
    problems.push("the run's job list was cut short, so a required job could be missing from it");
  }
  return problems;
}

/**
 * The one job each required context names, or why it cannot be named: two jobs carrying one name have no winner.
 *
 * @returns per context, its job, `missing`, or `duplicate`
 */
function requiredJobs({
  requiredContexts,
  jobs,
}: {
  requiredContexts: readonly string[];
  jobs: readonly TrainJob[];
}): readonly { readonly context: string; readonly job: TrainJob | "missing" | "duplicate" }[] {
  return requiredContexts.map((context) => {
    const named = jobs.filter((job) => job.name === context);
    if (named.length > 1) {
      return { context, job: "duplicate" as const };
    }
    const [job] = named;
    if (job === undefined) {
      return { context, job: "missing" as const };
    }
    return { context, job };
  });
}

/** Where one required context stands in the run: passed, still to come, or a reason the run is red. */
type RequiredContextState =
  { readonly kind: "passed" } | { readonly kind: "pending" } | { readonly kind: "failed"; readonly line: string };

/**
 * Judge one required context against the job that names it.
 *
 * @param completed whether the run as a whole has completed, which turns a missing job from pending into red
 * @returns passed, pending, or failed with the line a reader acts on
 */
function requiredContextState({
  context,
  job,
  completed,
}: {
  context: string;
  job: TrainJob | "missing" | "duplicate";
  completed: boolean;
}): RequiredContextState {
  if (job === "duplicate") {
    return { kind: "failed", line: `two jobs in the run are named ${context}, so neither can stand for it` };
  }
  if (job === "missing") {
    return completed ? { kind: "failed", line: `the run completed with no ${context} job` } : { kind: "pending" };
  }
  if (job.status !== "completed") {
    return { kind: "pending" };
  }
  if (job.conclusion === "success") {
    return { kind: "passed" };
  }
  if (job.conclusion === null) {
    return { kind: "failed", line: `${context} concluded with no conclusion` };
  }
  return { kind: "failed", line: `${context} concluded ${job.conclusion}` };
}

/**
 * Judge the dispatched run: red as soon as anything rules it out, waiting while a required job is unfinished or not
 * yet created or the run is still going, green only when the run has completed and every required context is a job of
 * it that concluded `success`.
 *
 * @param expectedSha the full sha of the simulated chain's last commit, the train branch's tip
 * @param requiredContexts every context the base branch requires that the workflow declares a job for
 *   (`./lapTrainSplit.ts`); each other one is judged on the members' own heads
 * @param run the run the dispatch created, read afresh BEFORE `jobs`, so a run that reads completed has a final job list
 * @param jobs every job of that run's first attempt, the one the dispatch started
 * @param jobsTruncated whether the job listing stopped before its end
 * @returns the verdict, with the run's address on every line a reader acts on
 */
export function trainVerdict({
  expectedSha,
  requiredContexts,
  run,
  jobs,
  jobsTruncated,
}: {
  expectedSha: string;
  requiredContexts: readonly string[];
  run: TrainRun;
  jobs: readonly TrainJob[];
  jobsTruncated: boolean;
}): TrainVerdict {
  const identity = runIdentityProblems({ expectedSha, jobsTruncated, requiredContexts, run });
  if (identity.length > 0) {
    return { kind: "red", lines: identity.map((line) => `${line} (${run.htmlUrl})`) };
  }
  const completed = run.status === "completed";
  const failures: string[] = [];
  const pending: string[] = [];
  for (const { context, job } of requiredJobs({ jobs, requiredContexts })) {
    const state = requiredContextState({ completed, context, job });
    if (state.kind === "failed") {
      failures.push(state.line);
    } else if (state.kind === "pending") {
      pending.push(context);
    }
  }
  if (failures.length > 0) {
    return { kind: "red", lines: failures.map((line) => `${line} (${run.htmlUrl})`) };
  }
  if (pending.length > 0) {
    return { kind: "waiting", line: `waiting on ${pending.join(", ")} (${run.htmlUrl})` };
  }
  if (!completed) {
    return {
      kind: "waiting",
      line: `every required context passed so far, waiting on the run to complete (${run.htmlUrl})`,
    };
  }
  return {
    kind: "green",
    line: `all ${String(requiredContexts.length)} required contexts ${TRAIN_WORKFLOW} declares passed on ${expectedSha.slice(0, 10)} (${run.htmlUrl})`,
  };
}
