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
    606  acme0606  failure          41000000002   desktop-e2e, build
    599  acme0599  success          41000000001   none
```

`--json` carries the same as `runs[].headSha`, `.conclusion`, `.id` and `.failedJobs`, where `[]` is a complete
read that found none and an ABSENT `failedJobs` is a run whose jobs could not be read completely.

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
- **Only COMPLETED runs are listed**, so a commit whose run is still going is absent rather than green;
  `github checks` reads a live one.
- **`build` reads red whenever any leg does**, because its one step requires every leg to succeed. Read the
  other failed job first.
