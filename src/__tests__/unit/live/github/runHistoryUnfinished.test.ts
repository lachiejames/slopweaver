/**
 * An UNFINISHED run in a `github ci-runs` window: listed, never read, never timed.
 *
 * The runs request carries no status filter (GitHub's `status=completed` listing was measured leaving a
 * finished run out), so a window can hold a run that is still going. These cases pin that such a run is
 * judged on its own `status` alone, and that the finished runs around it are read exactly as before.
 */

import { describe, expect, it } from "vitest";
import { ok, unwrap } from "../../../../lib/result.js";
import { isFinishedRun, readRunHistory } from "../../../../live/github/runHistory.js";
import { renderRunHistoryJson } from "../../../../live/github/runHistoryReport.js";

const RUN_ROW = {
  conclusion: "success",
  created_at: "2026-09-19T10:00:00Z",
  event: "push",
  head_sha: "a1b2c3d4e5f6a7b8",
  html_url: "https://github.com/octo-self/slopweaver/actions/runs/1",
  id: 1,
  run_number: 101,
  status: "completed",
};

const JOB_ROW = {
  completed_at: "2026-09-19T10:07:30Z",
  conclusion: "success",
  created_at: "2026-09-19T10:00:00Z",
  name: "lint",
  started_at: "2026-09-19T10:00:30Z",
};

const address = { owner: "octo-self", repo: "slopweaver" };
const selection = { branch: "main", event: "push", runs: 2, workflow: "ci.yml" };
const nowIso = (): string => "2026-09-20T00:00:00.000Z";

describe("isFinishedRun", () => {
  it("finishes only a run whose status is exactly completed", () => {
    const statuses = ["completed", "queued", "in_progress", "waiting", "requested", "pending", "Completed", ""];
    expect(statuses.map((status) => [status, isFinishedRun({ run: { status } })])).toEqual([
      ["completed", true],
      ["queued", false],
      ["in_progress", false],
      ["waiting", false],
      ["requested", false],
      ["pending", false],
      ["Completed", false],
      ["", false],
    ]);
  });
});

describe("readRunHistory over an unfinished run", () => {
  it("lists an unfinished run without reading its jobs, and still reads the finished run behind it", async () => {
    const jobsReadFor: number[] = [];
    const read = await readRunHistory({
      ...address,
      ...selection,
      fetchJobs: async ({ runId }) => {
        jobsReadFor.push(runId);
        return ok({ data: { jobs: [JOB_ROW, { ...JOB_ROW, conclusion: "failure", name: "desktop-e2e" }] } });
      },
      fetchRuns: async () =>
        ok({
          data: {
            workflow_runs: [
              { ...RUN_ROW, conclusion: null, head_sha: "feedface00", id: 2, run_number: 102, status: "queued" },
              { ...RUN_ROW, conclusion: "failure" },
            ],
          },
        }),
      nowIso,
    });
    const document = unwrap(read);
    expect(jobsReadFor).toEqual([1]);
    expect(document.runs.map((run) => [run.id, run.headSha, run.status, run.conclusion, run.failedJobs])).toEqual([
      [2, "feedface00", "queued", undefined, undefined],
      [1, "a1b2c3d4e5f6a7b8", "completed", "failure", ["desktop-e2e"]],
    ]);
    expect(document.jobs.map((job) => [job.name, job.runs, job.unreadable, job.skipped])).toEqual([
      ["lint", 1, 0, 0],
      ["desktop-e2e", 1, 0, 0],
    ]);
    expect(document.residue).toEqual([]);
  });

  it("answers a window of only unfinished runs as listed runs, never as no run matched", async () => {
    const jobsReadFor: number[] = [];
    const read = await readRunHistory({
      ...address,
      ...selection,
      fetchJobs: async ({ runId }) => {
        jobsReadFor.push(runId);
        return ok({ data: { jobs: [JOB_ROW] } });
      },
      fetchRuns: async () =>
        ok({
          data: {
            workflow_runs: [
              { ...RUN_ROW, conclusion: null, id: 2, run_number: 102, status: "in_progress" },
              { ...RUN_ROW, conclusion: null, status: "waiting" },
            ],
          },
        }),
      nowIso,
    });
    const document = unwrap(read);
    expect(jobsReadFor).toEqual([]);
    expect(document.runs.map((run) => [run.id, run.status, run.failedJobs])).toEqual([
      [2, "in_progress", undefined],
      [1, "waiting", undefined],
    ]);
    expect(document.jobs).toEqual([]);
    expect(document.residue).toEqual([]);
  });

  it("drops a conclusion an unfinished run's payload carries, from the outcome and from its JSON row", async () => {
    const read = await readRunHistory({
      ...address,
      ...selection,
      fetchJobs: async () => ok({ data: { jobs: [JOB_ROW] } }),
      fetchRuns: async () =>
        ok({ data: { workflow_runs: [{ ...RUN_ROW, conclusion: "success", status: "in_progress" }] } }),
      nowIso,
    });
    const document = unwrap(read);
    expect(document.runs.map((run) => [run.status, run.conclusion, run.failedJobs])).toEqual([
      ["in_progress", undefined, undefined],
    ]);
    const parsed: unknown = JSON.parse(renderRunHistoryJson({ document }));
    const row = (parsed as { runs: readonly Record<string, unknown>[] }).runs[0]!;
    expect(row["status"]).toBe("in_progress");
    expect(Object.keys(row)).not.toContain("conclusion");
  });

  it("still reads the jobs of a completed run that carries no conclusion", async () => {
    const jobsReadFor: number[] = [];
    const read = await readRunHistory({
      ...address,
      ...selection,
      fetchJobs: async ({ runId }) => {
        jobsReadFor.push(runId);
        return ok({ data: { jobs: [JOB_ROW] } });
      },
      fetchRuns: async () => ok({ data: { workflow_runs: [{ ...RUN_ROW, conclusion: null }] } }),
      nowIso,
    });
    expect(jobsReadFor).toEqual([1]);
    expect(unwrap(read).runs.map((run) => [run.status, run.conclusion, run.failedJobs])).toEqual([
      ["completed", undefined, []],
    ]);
  });
});
