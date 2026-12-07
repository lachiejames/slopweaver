# A worktree's console records into a proof home — `--proof-home`

The call leg's own page is [e2e.md](e2e.md). This page is the one way a CONSOLE change is proven on a real call
before it lands: the leg runs against the worktree's console, and that console records every call into a fresh proof
home, never into the owner's live talk store.

```bash
slopweaver desktop e2e --checkout <worktree> --call --only call-live --proof-home "$(mktemp -d)/proof"
```

The run starts the worktree's console itself (`scripts/docs-site.sh --start` with `SLOPWEAVER_HOME=<dir>`) and stops
it at the end. `talk transcript`'s gate is unchanged and still refuses a non-owner console whose home reaches the live
one (`non-owner-console-live-talk`); a fresh home is admitted, which is the whole mechanism.

## Refusals

| Code                         | When                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------- |
| `CALL_PROOF_HOME_REQUIRED`   | `--call` on a worktree's console without `--proof-home`                                       |
| `CALL_PROOF_HOME_UNWANTED`   | `--proof-home` on the owner's console, or with no `--call`                                    |
| `CALL_PROOF_HOME_UNSAFE`     | the directory is not empty, or reaches a live home (`liveHomeReach`)                          |
| `CALL_CONSOLE_HOME_UNPROVEN` | a console already serves the worktree, or its run record does not name this worktree and home |
| `CALL_CONSOLE_START_FAILED`  | `docs-site.sh --start` failed or timed out                                                    |

Every one is refused before anything launches.

## What keeps it honest

- **Vetted before anything starts** (`src/cli/commands/desktop/e2eProofConsole.ts`): created if absent, resolved to its
  real path, EMPTY, and reaching no live home — not one, not inside one, no `profile.json`, no link out. A console
  already serving the worktree is refused, never adopted or stopped.
- **Proved, not assumed.** The run record `docs-site.sh` writes carries `home`; the leg launches only when the record
  names this worktree and the proof home, re-checks the same record before every scenario, and at the end stops only
  the console whose pid, port, start, home and worktree it proved.
- **Paid on the owner's plan, nothing copied.** The console carries `SLOPWEAVER_TALK_PLAN_HOME=<owner's home>`, and an
  `instance: "e2e"` offer passes `talk offer --test-instance e2e --plan-home <it>`, which routes the plan from the
  owner's register read in place while every mint input still comes from the proof home (`offerHomesOf`). The owner's
  own call never carries it.
- **The owner stays protected from the owner's home.** The on-call hold, the leg's lock and the older run records are
  read from the owner's home; open and overlapping calls are watched in BOTH call stores; call evidence and transcripts
  are read from the proof home. `report.json`'s `callStore` names the home the calls went to and the proof console.

The proof home is kept after the run, so its calls can be read back: `slopweaver talk unread --home <dir>`.
