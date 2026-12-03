# Hosted train: one Actions run tests a batch, then every member lands

```bash
slopweaver github lap --repo <owner/name> --number a,b,c --train --dry-run   # the chain, and what the train would do
slopweaver github lap --repo <owner/name> --number a,b,c --train --land      # one hosted run, then every member
```

`--train` keeps a batch lap ([local-lap.md](local-lap.md)) up to the simulated chain, then tests `s_n` on ONE
hosted Actions run in place of the lanes here. Even one member is a train of one, landed through the batch path, so
it takes `--codex-loop-incomplete <n>=<reason>` and never `--acknowledge`. It needs `--land` or `--dry-run`, and
refuses `--land-only`. Under the machine's lap lock it:

1. reads every context the base requires (classic protection and rulesets together), refusing an empty or
   unreadable set before anything is published, and splits it by whether `ci.yml` AT `s_n` has a job of that
   name: one it has is judged on the run, every other one (`main`'s `dev-gate`, which `pr-body-gate.yml` runs) on
   each member's own head in step 6. No list of names, no skip. A split leaving the run nothing to judge is refused.
   The preflight applies the same split for `--train` only, printing a note per member-judged context; a lap run
   here still refuses a context it never posts;
2. publishes `s_n` on `train/<s_n>` with an exact absent-ref lease and reads the remote back, both against
   `origin`'s one resolved push url. A branch already
   there is reused only at exactly `s_n`. The push is a plain `git push`, so the repository's own `pre-push` hook
   runs as for any push and refuses a dirty checkout;
3. dispatches `ci.yml` there with `base_sha` set to the base tip the chain was simulated over, and keeps the run
   GitHub names (`return_run_details`). The workflow's `workflow_dispatch` trigger requires that input;
4. reads that run and its first attempt's jobs until every run-judged context is a job of THAT attempt, started by
   `workflow_dispatch` at exactly `s_n`, that concluded `success`, and the run itself read completed just before those jobs
   were read: a run still going is waiting however green its jobs so far. A failed, missing or duplicated job, a run on
   another head, a run someone re-ran (any attempt but the first), or a job list cut short is red. Past an hour it is red too, and nothing lands. On red, a run still going is
   cancelled and read back until it completes (for at most five minutes), so it stops spending hosted minutes; a
   cancel that is refused, fails or never completes is printed beside the red, which stands either way;
5. whatever the run ended in, deletes `train/<s_n>` only while it still points at `s_n`, and reads it back gone.
   That holds from the publish attempt on, so a push that landed before its read-back failed is removed too. A
   branch that moved is left standing and named. A SIGINT, SIGTERM or SIGHUP
   drains the same delete before the lap exits; a SIGKILL leaves the branch, which `train/<s_n>` names;
6. on green, and only with that branch gone, reads the required set again, then reads every member's own head:
   each member-judged context must be a check run there that concluded `SUCCESS`, on exactly the head the chain was
   built from, from a check list read whole. Red, skipped, missing, still running, only a commit status, a moved
   head or an unreadable list stops the train. Then it lands every member in order exactly as a batch does,
   reading that member's own checks again the same way immediately before its merge: any of those cases there
   stops the train at that member, the ones before it landed and none after. A delete
   that was refused or failed, a branch that moved, or a context the base began requiring while the run was judged
   stops the train before anything lands too.

Each write (the publish, the dispatch, the cancel, the delete) goes through the door, its artifact naming the repository,
branch, tested commit, base tip and workflow. Nothing is posted on a member's head, so a stopped train has no
green there to withdraw and posts no failure either. No lane runs here and no throwaway store starts. The batch has
no per-member preflight: a member's own checks are read after the run is green and again before its own merge,
never before the run is dispatched. What remains is the gap between that last read and GitHub applying the merge,
which no client-side read can close.
