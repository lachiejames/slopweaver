/**
 * The GitHub surface `slopweaver github lap --train` reads and writes: the contexts the base requires, the one
 * `workflow_dispatch` run on the train branch with its jobs, and that branch's tip and delete. Kept apart from
 * `./lapApi.ts` so a lap that runs its lanes on this machine never builds it, and that surface's fakes are untouched.
 * Every call sits behind the same wall deadline as the lap's own (`./lapApiDeadline.ts` says why).
 */

import { ResultAsync } from "neverthrow";
import { branchTipVia, deleteBranchAtTipVia } from "../../corpus/github/refs.js";
import {
  cancelWorkflowRunVia,
  type DispatchedRun,
  dispatchWorkflowVia,
  type WorkflowJobState,
  type WorkflowRunState,
  workflowRunJobsVia,
  workflowRunVia,
} from "../../corpus/github/workflowRuns.js";
import { makeGithubWriteCtx } from "../../corpus/github/writeCtx.js";
import type { IngestError } from "../../lib/ingestError.js";
import type { RequiredCheckContexts } from "../../live/github/branchProtection.js";
import type { GithubChecksSnapshot } from "../../live/github/checks.js";
import { DECISION_CHECK_LIMIT, makeFetchGithubChecks } from "../../live/github/checksRead.js";
import type { GithubLiveError } from "../../live/github/errors.js";
import { makeGithubMergeQueueReads } from "../../live/github/mergeQueue.js";
import { githubReadGraphql, githubReadRest } from "../../live/github/read.js";
import {
  LAP_GITHUB_CALL_TIMEOUT_MS,
  type LapDeadlineTimer,
  realLapDeadlineTimer,
  withLapDeadline,
} from "./lapApiDeadline.js";
import type { GithubWritePrivacy } from "./writePrivacy.js";

/** Injectable read/write surface of a train; tests provide plain fakes. */
export interface GithubTrainApi {
  /** Every context the base branch requires, classic protection and rulesets unioned; a deadline ends it as an `IngestError`. */
  requiredContexts(args: {
    owner: string;
    repo: string;
    branch: string;
  }): ResultAsync<RequiredCheckContexts, GithubLiveError | IngestError>;
  /** Start one `workflow_dispatch` run on a branch, naming the run it created; sent once. */
  dispatch(args: {
    owner: string;
    repo: string;
    workflow: string;
    ref: string;
    inputs: Readonly<Record<string, string>>;
  }): ResultAsync<DispatchedRun, IngestError>;
  /** The dispatched run, read afresh. */
  run(args: { owner: string; repo: string; runId: number }): ResultAsync<WorkflowRunState, IngestError>;
  /** Ask GitHub to cancel the dispatched run; accepted, not done, until a read finds it completed. Sent once. */
  cancelRun(args: { owner: string; repo: string; runId: number }): ResultAsync<void, IngestError>;
  /** The jobs of one named attempt of the run, and whether the one page read was cut short. */
  jobs(args: {
    owner: string;
    repo: string;
    runId: number;
    attempt: number;
  }): ResultAsync<{ readonly jobs: readonly WorkflowJobState[]; readonly truncated: boolean }, IngestError>;
  /**
   * One member pull request's head and its checks, latest per name, walked up to `DECISION_CHECK_LIMIT` contexts:
   * the read a context the workflow cannot show is judged on.
   */
  memberChecks(args: {
    owner: string;
    repo: string;
    number: number;
  }): ResultAsync<GithubChecksSnapshot, GithubLiveError | IngestError>;
  /** A branch's live tip, undefined when the branch is absent. */
  branchTip(args: { owner: string; repo: string; branch: string }): ResultAsync<string | undefined, IngestError>;
  /** Delete a branch only while it is still at `tip`, in one compare-and-swap GitHub applies under its own lock. */
  deleteBranchAtTip(args: { owner: string; repo: string; branch: string; tip: string }): ResultAsync<void, IngestError>;
}

/**
 * Every method of the train's surface behind its own deadline, spelled out per method so the operation each one
 * names is reviewable and a method added to `GithubTrainApi` fails to compile here.
 *
 * @param api the unbounded surface
 * @param ms how long each call may take
 * @param timer the deadline seam
 * @returns the same surface, each call ending in `LAP_GITHUB_TIMEOUT` at the latest by its deadline
 */
export function boundedTrainApi({
  api,
  ms,
  timer,
}: {
  api: GithubTrainApi;
  ms: number;
  timer: LapDeadlineTimer;
}): GithubTrainApi {
  const bound = <T, E>({ operation, call }: { operation: string; call: () => ResultAsync<T, E> }) =>
    withLapDeadline({ call, ms, operation: `github.lap.train.${operation}`, timer });
  return {
    branchTip: (args) => bound({ call: () => api.branchTip(args), operation: "branchTip" }),
    cancelRun: (args) => bound({ call: () => api.cancelRun(args), operation: "cancelRun" }),
    deleteBranchAtTip: (args) => bound({ call: () => api.deleteBranchAtTip(args), operation: "deleteBranchAtTip" }),
    dispatch: (args) => bound({ call: () => api.dispatch(args), operation: "dispatch" }),
    jobs: (args) => bound({ call: () => api.jobs(args), operation: "jobs" }),
    memberChecks: (args) => bound({ call: () => api.memberChecks(args), operation: "memberChecks" }),
    requiredContexts: (args) => bound({ call: () => api.requiredContexts(args), operation: "requiredContexts" }),
    run: (args) => bound({ call: () => api.run(args), operation: "run" }),
  };
}

/**
 * Build the production train surface, every call behind its own wall deadline.
 *
 * @param token the GitHub token
 * @returns the required-context read, the dispatch with its run and job reads and its cancel, each member's checks,
 *   and the branch tip and delete
 */
export function makeGithubTrainApi({ privacy, token }: { privacy: GithubWritePrivacy; token: string }): GithubTrainApi {
  const ctx = makeGithubWriteCtx({ privacy, token });
  const graphql = githubReadGraphql({ token });
  const queueReads = makeGithubMergeQueueReads({ graphql, rest: githubReadRest({ token }) });
  const fetchChecks = makeFetchGithubChecks({ graphql });
  const unbounded: GithubTrainApi = {
    branchTip: ({ owner, repo, branch }) => branchTipVia({ ctx, input: { branch, owner, repo } }),
    cancelRun: ({ owner, repo, runId }) => cancelWorkflowRunVia({ ctx, input: { owner, repo, runId } }),
    deleteBranchAtTip: ({ owner, repo, branch, tip }) =>
      deleteBranchAtTipVia({ ctx, input: { branch, createTag: undefined, holdTag: undefined, owner, repo, tip } }),
    dispatch: ({ owner, repo, workflow, ref, inputs }) =>
      dispatchWorkflowVia({ ctx, input: { inputs, owner, ref, repo, workflow } }),
    jobs: ({ owner, repo, runId, attempt }) => workflowRunJobsVia({ ctx, input: { attempt, owner, repo, runId } }),
    memberChecks: ({ owner, repo, number }) =>
      new ResultAsync(fetchChecks({ limit: DECISION_CHECK_LIMIT, number, owner, repo })),
    requiredContexts: ({ owner, repo, branch }) =>
      new ResultAsync(queueReads.requiredContexts({ branch, owner, repo })),
    run: ({ owner, repo, runId }) => workflowRunVia({ ctx, input: { owner, repo, runId } }),
  };
  return boundedTrainApi({ api: unbounded, ms: LAP_GITHUB_CALL_TIMEOUT_MS, timer: realLapDeadlineTimer });
}
