# Did this commit pass CI — `github ci-runs`'s run section

`github checks` reads a pull request. A commit with none, a push to `main`, is read here:

```bash
slopweaver github ci-runs --branch main --event push --runs 5
```

Under the job table ([CI timings](ci-timings.md)) it prints one line per run, newest first: run number,
commit, conclusion, run id and the jobs that failed. The run id is what `github run-log <run-id>` takes to read
the red leg ([job logs](job-logs.md)).

```text
runs (newest first):
      #  commit    conclusion       run id        failed jobs
    611  acme0611  queued           41000000003   not finished
    606  acme0606  failure          41000000002   desktop-e2e, build
    599  acme0599  success          41000000001   none
```

`--json` carries the same as `runs[].headSha`, `.status`, `.conclusion`, `.id` and `.failedJobs`, where `[]` is
a complete read that found none. An ABSENT `failedJobs` claims nothing, and `.status` says why: anything but
`completed` is a run not yet finished, whose jobs were not read; `completed` is a run whose jobs could not be
read completely.

## What each cell claims

- **The run's own conclusion is the verdict.** A run can read `failure` with `none`: a workflow that failed
  before any job did names no job.
- **A failed job** is one `isUnsuccessfulJob` (`src/live/github/jobLogShape.ts`) judges red — `failure`,
  `cancelled`, `timed_out` or `action_required`, the same set `run-log` reads a red leg by.
- **Every attempt is read.** Jobs come through `readAllAttemptJobRows` (`src/live/github/runJobAttempts.ts`),
  every attempt and page, because a "re-run failed jobs" attempt holds only what it re-ran. Each job is read at
  the latest attempt that ran it, so a leg that failed and then passed on a re-run is not listed as failed.
- **`jobs unreadable` claims nothing**: that run's jobs page could not be read, a job row carried no name and
  could itself have been the failure, or a job carried no conclusion (still running, or malformed). It never
  means nothing failed.
- **Runs of EVERY status are listed.** A run whose `status` is not exactly `completed` prints that status in
  the conclusion cell and `not finished` for failed jobs. It is never timed and never read as a pass.
  MEASURED: GitHub's `status=completed` listing left out a finished `success` run on `main`
  for more than 50 minutes. The unfiltered listing returned it, so the request carries no status filter and
  each run's own status is judged here. Reproduce right after a landing, and compare the newest run with the
  newest one GitHub's Actions page shows:
  `slopweaver github ci-runs --branch main --event push --runs 4 --json`.
- **A `completed` run with no conclusion prints `completed`**, which is no verdict. Its jobs are still read.
- **`build` reads red whenever any leg does**, because its one step requires every leg to succeed. Read the
  other failed job first.
