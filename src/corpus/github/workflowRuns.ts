/**
 * One Actions workflow run — read it, list a commit's runs, list its jobs, dispatch one, cancel one, and re-run its
 * failed jobs.
 * The transport behind `slopweaver github rerun` and `github lap --train`, in the write lane's own client rather than
 * `./write.ts`, which sits at its file-size ceiling.
 *
 * Re-running is the act a seat reached for raw `gh run rerun --failed` to do, because no verb
 * did it. GitHub answers `POST /actions/runs/{id}/rerun-failed-jobs` with a bare 201 and nothing else, so what
 * proves the write landed is a separate read of the run: its `run_attempt` advances synchronously.
 */
import { z } from "zod";
import { defineBoundary } from "#lib/boundary.js";
import type { IngestError } from "../../lib/ingestError.js";
import { safeProviderCall } from "../../lib/providerCall.js";
import type { ResultAsync } from "../../lib/result.js";
import type { RepoRef, WriteCtx } from "./write.js";

/**
 * The dispatch endpoint's 200 answer. Read through a strict boundary because the SDK's bundled endpoint types predate
 * `return_run_details` and type only the 204, so they name no field of the run this call needs.
 */
const DISPATCH_RESPONSE = defineBoundary({
  endpoint: "POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches",
  schema: z.strictObject({ html_url: z.string(), run_url: z.string(), workflow_run_id: z.number() }),
});

/** The page size a commit's runs are listed at — one page, since one commit rarely starts more than a handful. */
const RUNS_PAGE_SIZE = 100;

/** One workflow run, narrowed to what deciding and confirming a re-run needs. */
export interface WorkflowRunState {
  readonly id: number;
  readonly name: string;
  readonly htmlUrl: string;
  readonly headSha: string;
  /** The workflow file this is a run of — with `event`, what a newer run on the same commit supersedes. */
  readonly workflowId: number;
  /** What triggered it: `pull_request`, `push`, `merge_group`, … */
  readonly event: string;
  /** `queued`, `in_progress`, `completed`, … — null when GitHub has not assigned one yet. */
  readonly status: string | null;
  /** `success`, `failure`, `cancelled`, `timed_out`, … — null until the run completes. */
  readonly conclusion: string | null;
  /** Which attempt this is, counting from 1; undefined when GitHub's payload omitted it. */
  readonly runAttempt: number | undefined;
}

/** The fields of GitHub's run payload this module reads. */
interface RawRun {
  readonly id: number;
  readonly name?: string | null;
  readonly html_url: string;
  readonly head_sha: string;
  readonly workflow_id: number;
  readonly event: string;
  readonly status: string | null;
  readonly conclusion: string | null;
  readonly run_attempt?: number;
}

/** Narrow one run payload. A run with no name is named by its id, which is what GitHub's own UI falls back to. */
function toRunState({ run }: { run: RawRun }): WorkflowRunState {
  let name = `run ${String(run.id)}`;
  if (typeof run.name === "string" && run.name.length > 0) {
    name = run.name;
  }
  return {
    conclusion: run.conclusion,
    event: run.event,
    headSha: run.head_sha,
    htmlUrl: run.html_url,
    id: run.id,
    name,
    runAttempt: run.run_attempt,
    status: run.status,
    workflowId: run.workflow_id,
  };
}

/**
 * Read one workflow run. Repeatable, so transient retries are allowed.
 *
 * @param ctx the shared client and rate-limit scope
 * @param input the repository and the run's numeric id
 * @returns the run's state, or the provider failure
 */
export function workflowRunVia({
  ctx,
  input,
}: {
  ctx: WriteCtx;
  input: RepoRef & { runId: number };
}): ResultAsync<WorkflowRunState, IngestError> {
  const { owner, repo, runId } = input;
  return safeProviderCall({
    execute: async () => {
      const res = await ctx.client.rest.actions.getWorkflowRun({ owner, repo, run_id: runId });
      return toRunState({ run: res.data });
    },
    operation: "github.actions.getWorkflowRun",
    provider: "github",
    retryMode: "transient",
    scopeId: ctx.scopeId,
  });
}

/**
 * Every workflow run GitHub started for one commit, across every event, with whether the one page read
 * reached the end — a caller claiming "nothing failed" must refuse a truncated read.
 *
 * @param ctx the shared client and rate-limit scope
 * @param input the repository and the commit's full SHA
 * @returns the runs and whether the list was truncated, or the provider failure
 */
export function runsForHeadVia({
  ctx,
  input,
}: {
  ctx: WriteCtx;
  input: RepoRef & { headSha: string };
}): ResultAsync<{ readonly runs: readonly WorkflowRunState[]; readonly truncated: boolean }, IngestError> {
  const { owner, repo, headSha } = input;
  return safeProviderCall({
    execute: async () => {
      const res = await ctx.client.rest.actions.listWorkflowRunsForRepo({
        head_sha: headSha,
        owner,
        per_page: RUNS_PAGE_SIZE,
        repo,
      });
      const runs = res.data.workflow_runs.map((run) => toRunState({ run }));
      return { runs, truncated: res.data.total_count > runs.length };
    },
    operation: "github.actions.listWorkflowRunsForRepo",
    provider: "github",
    retryMode: "transient",
    scopeId: ctx.scopeId,
  });
}

/** The page size a run's jobs are listed at: one page, with whether it reached the end, never read as whole. */
const JOBS_PAGE_SIZE = 100;

/** One job of a workflow run, narrowed to what judging the run needs. */
export interface WorkflowJobState {
  readonly name: string;
  /** `queued`, `in_progress`, `completed`, … */
  readonly status: string;
  /** `success`, `failure`, `cancelled`, `timed_out`, `skipped`, … — null until the job completes. */
  readonly conclusion: string | null;
}

/**
 * Every job of ONE named attempt of a run, with whether the one page read reached the end — a caller judging the run
 * green must refuse a truncated read, since a required job could be on the page it never read. The attempt is named,
 * never "latest": a re-run someone else starts is a later attempt, and its jobs must never answer for the attempt
 * a caller started.
 *
 * @param ctx the shared client and rate-limit scope
 * @param input the repository, the run's numeric id and which attempt of it, counting from 1
 * @returns the jobs and whether the list was truncated, or the provider failure
 */
export function workflowRunJobsVia({
  ctx,
  input,
}: {
  ctx: WriteCtx;
  input: RepoRef & { runId: number; attempt: number };
}): ResultAsync<{ readonly jobs: readonly WorkflowJobState[]; readonly truncated: boolean }, IngestError> {
  const { owner, repo, runId, attempt } = input;
  return safeProviderCall({
    execute: async () => {
      const res = await ctx.client.rest.actions.listJobsForWorkflowRunAttempt({
        attempt_number: attempt,
        owner,
        per_page: JOBS_PAGE_SIZE,
        repo,
        run_id: runId,
      });
      const jobs = res.data.jobs.map((job) => ({ conclusion: job.conclusion, name: job.name, status: job.status }));
      return { jobs, truncated: res.data.total_count > jobs.length };
    },
    operation: "github.actions.listJobsForWorkflowRunAttempt",
    provider: "github",
    retryMode: "transient",
    scopeId: ctx.scopeId,
  });
}

/** The run a dispatch created, as GitHub names it when the dispatch asks for the run's details. */
export interface DispatchedRun {
  readonly runId: number;
  readonly htmlUrl: string;
}

/**
 * Start one `workflow_dispatch` run of a workflow on a ref, asking GitHub for the run it created. Sent once
 * (`retryMode: "never"`): a dispatch replayed after a lost answer starts a SECOND run, and only the one this call
 * names is ever judged. GitHub answers 200 with the run's id only when `return_run_details` is honoured; any other
 * answer is refused, because a run may have started that nothing here can name.
 *
 * @param ctx the shared client and rate-limit scope
 * @param input the repository, the workflow's file name or id, the branch to run it on, and the inputs the workflow
 *   declares, every one of them sent as given
 * @returns the created run's id and address, or the provider failure
 */
export function dispatchWorkflowVia({
  ctx,
  input,
}: {
  ctx: WriteCtx;
  input: RepoRef & { workflow: string; ref: string; inputs: Readonly<Record<string, string>> };
}): ResultAsync<DispatchedRun, IngestError> {
  const { owner, repo, workflow, ref, inputs } = input;
  return safeProviderCall({
    execute: async () => {
      const res = await ctx.client.rest.actions.createWorkflowDispatch({
        inputs: { ...inputs },
        owner,
        ref,
        repo,
        return_run_details: true,
        workflow_id: workflow,
      });
      // Widened on purpose: the SDK's types know only the 204 this call asks GitHub not to send.
      const status: number = res.status;
      if (status !== 200) {
        throw new Error(
          `GitHub answered ${String(status)} to dispatching ${workflow} on ${ref}, not 200 naming the run it created; a run may have started, and nothing names it`,
        );
      }
      const run = DISPATCH_RESPONSE.parse({ value: res.data });
      if (run.isErr()) {
        throw new Error(`${run.error.message}; a run may have started, and nothing names it`);
      }
      return { htmlUrl: run.value.html_url, runId: run.value.workflow_run_id };
    },
    operation: "github.actions.createWorkflowDispatch",
    provider: "github",
    retryMode: "never",
    scopeId: ctx.scopeId,
  });
}

/**
 * Ask GitHub to cancel one workflow run. Sent once: GitHub answers 202 and cancels asynchronously, so its answer says
 * only that the request was accepted, and what proves the run stopped is a separate read of it reaching `completed`.
 *
 * @param ctx the shared client and rate-limit scope
 * @param input the repository and the run's numeric id
 * @returns nothing on GitHub's acceptance, or the provider failure
 */
export function cancelWorkflowRunVia({
  ctx,
  input,
}: {
  ctx: WriteCtx;
  input: RepoRef & { runId: number };
}): ResultAsync<void, IngestError> {
  const { owner, repo, runId } = input;
  return safeProviderCall({
    execute: async () => {
      await ctx.client.rest.actions.cancelWorkflowRun({ owner, repo, run_id: runId });
    },
    operation: "github.actions.cancelWorkflowRun",
    provider: "github",
    retryMode: "never",
    scopeId: ctx.scopeId,
  });
}

/**
 * Re-run every failed job of one completed workflow run, and the jobs that depend on them. Sent once; the
 * caller confirms with a separate read, because GitHub's 201 carries no body.
 *
 * @param ctx the shared client and rate-limit scope
 * @param input the repository and the run's numeric id
 * @returns nothing on GitHub's acceptance, or the provider failure
 */
export function rerunFailedJobsVia({
  ctx,
  input,
}: {
  ctx: WriteCtx;
  input: RepoRef & { runId: number };
}): ResultAsync<void, IngestError> {
  const { owner, repo, runId } = input;
  return safeProviderCall({
    execute: async () => {
      await ctx.client.rest.actions.reRunWorkflowFailedJobs({ owner, repo, run_id: runId });
    },
    operation: "github.actions.reRunWorkflowFailedJobs",
    provider: "github",
    retryMode: "never",
    scopeId: ctx.scopeId,
  });
}
