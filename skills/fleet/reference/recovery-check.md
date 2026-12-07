# The Recovery check

The owner's spec is "never locked out": when the fleet is down, the owner can find out in plain words which vendor can
still start a session, and what the one step is when neither can. `slopweaver fleet recover` is that check, and when
the supervisor is down it seats a new one on the first plan that passes. It runs from the command line, when the
owner presses Recovery in the desktop app, or once per outage when the app reads the supervisor down.

```bash
slopweaver fleet recover [--home <dir>]   # one JSON line; exit 0 both vendors and the supervisor up or starting, 3 one or none, or a down supervisor not restarted, 1 the check itself failed, 4 another check runs
slopweaver fleet chair [--json] [--home <dir>]   # the supervisor as a pass reads it first: no reap, takeover gate or Recovery lock; inside a cmux seat its cmux read stamps and, on a timeout, declines the dialog like any seat's; exit 0 on every reading
```

## What one pass does

- **It needs the desktop app, and nothing else.** Each vendor gets a throwaway session opened in the app through
  the app session harness (`src/fleet/recoveryHost.ts`). The vendor checks open no cmux connection, so they work
  when cmux is what is down. Two chair steps do touch cmux: the read of whether a chair cmux hosted is still listed,
  and a restart's `cmux spawn --harness app`, whose spawn deps connect to cmux's control and event sockets whatever
  the harness (`src/sessionHarness/recordedSpawn.ts`). The app card uses neither, and a refused connection fails
  nothing.
- **Every session is a visible card.** The owner can watch it and stop it (rule 2). The pass tries one session at a
  time, each plan at most once, and closes each card before the next opens (`src/fleet/recoveryPass.ts`).
- **The turn is a challenge, not a hello.** The prompt carries two random halves. A session passes only when its
  last answer is exactly their join, read off the app's own snapshot (`judgeRecoverySnapshot`,
  `src/fleet/recoveryCheck.ts`). A session that answers anything else fails with what it said. One that never
  answers inside two minutes fails on the deadline.
- **The plans are tried best first, the spawn gate's own way.** For Claude that is the register, the repaired probe
  sweep and the ranker (`src/fleet/recoveryClaude.ts`). For Codex it is the fleet read, the ranker and the seat
  preflight (`src/fleet/recoveryCodex.ts`). A plan the gate would refuse is listed as not tried, with its reason. The
  session still passes the credential gate, or the Codex browser door, as it opens, and no hatch is read.
- **Reading the Claude plans can refresh a token.** The probe sweep, and the credential gate each Claude launch
  passes, probe every plan and file the probe register under the home. A plan whose token has merely expired gets
  one `claude` refresh run under its own store, which rewrites that plan's keychain credential, exactly as a spawn's
  gate does.
- **A failing plan falls back to the next one, then the pass moves to the other vendor.** If no vendor starts and a
  plan was left out because it is signed out, the result names that plan's one sign-in command
  (`recoverySignInStep`).
- **Each session runs in an empty directory of its own:**
  `$SLOPWEAVER_HOME/sessions/recovery-scratch/<attempt>/fleet-recovery`. The directory is removed only once its
  session is proven gone. A session the pass cannot prove gone stops the pass, and the result reads
  `infrastructure-failed` with what could not be settled, never a verdict on either vendor. So does a launch the
  app never answered, since its card may still open after the pass gave up on it. The next pass closes whatever an
  earlier one left open before it opens anything.
- **It is bounded and single.** The whole pass gets twelve minutes, and the next attempt starts only if a full
  attempt still fits. Its own lock (`acquireFleetRecoverLock`, `src/fleet/locks.ts`) is separate from `fleet
resume`'s, so a resume pass never holds a check off. A second check gets exit 4.

## The supervisor

- **Read once, after the leftovers are closed** (`readRecoveryChair` over `readRecoveryChairVerdict`, `src/cli/commands/fleet/recoverChair.ts`;
  the pure verdict is `src/fleet/recoveryChairReading.ts`). Live is what the host says, never how recently the chair
  spoke: a pinned app session the app still runs, or a pinned workspace cmux's strict inventory still lists. That
  inventory measures the workspace, not the recorded session in it, so a listed workspace reads live whoever runs
  there now. cmux refuses its socket to the app's children, so on that refusal alone the inventory is cmux's
  AppleScript one, every workspace of every window, read whole or not at all (`src/cmux/appleScriptInventory.ts`).
  That is a window projection that can miss a workspace whose window is closing or restoring, so it alone says
  listed; a workspace it omits reads gone only when the recorded chair's Claude session is also measured not running
  (the live-session registry and a process check), and live while that session runs. A `fresh-supervisor-handoff-<n>` session already running beside a down chair is starting, so a second
  press opens no second chair. No record reads down, whatever cmux shows pinned. A pin record it cannot read restarts
  nothing and names the chair gate's own way back; a record naming a Codex thread, or a cmux chair cmux will not
  answer for, restarts nothing either, since neither can be measured gone.
- **Only a down chair is restarted.** Replacing a running supervisor is the owner's call: press Stop on its card,
  then Recovery. Before opening anything the press reaps the predecessor's run and runs `cmux takeover`'s own
  predecessor gate, so a chair the new one could not take over from is reported, not opened.
- **Seated on the first plan that passes,** through `cmux spawn --harness app --plan <alias>`, from a mechanical doc
  (`src/fleet/recoverySuccessor.ts`): invoke `/slopweaver:supervisor`, arm the sweep, take the pin (`cmux takeover`,
  or a bare `cmux pin` when no pin record names a chair), then read the predecessor's doc. Only a Claude plan seats a
  chair, on Fable: the spawn carries the chair-successor launcher's in-process marker, the one thing that lets a
  supervisor doc boot Fable with no hatch (`src/cmux/chairSuccessorLauncher.ts`); a typed `cmux spawn` keeps the
  Fable refusal. A Codex plan that passes opens no chair, since an app-hosted Codex chair can never pass takeover
  (`src/supervisor/pinnableChairHost.ts`): its check still counts, and the restart reads `spawn-refused`, `not
opened: …`. **A Claude chair opens whatever cmux says:** its bare `cmux pin` reads the record alone, so a cmux in
  `cmuxOnly` mode, a closed cmux, or a workspace cmux shows pinned with no record behind it stops nothing. The spawn
  opens past the fleet's spawn backoff (`recoveryChairSpawn`), since it seats the one supervisor
  the fleet is missing, a down chair's successor or the first when no record names one: a capacity hold never defers
  the restart.
- **A Recovery chair never asks the owner.** On a refusal its doc tells it to `handover abandon` and stop; the
  press reads the successor's run beside the pin, so a chair whose run asked the owner, ended or closed its row before
  it took the pin is `ended`: its card is closed, its row closed unless its run already did, and the next plan is tried
  in the same pass. A card the app cannot prove closed stops the pass (`CHAIR_CLOSE_FAILED`).
- **Restarted means the pin moved** to the new session while the app still runs it (`judgeRecoveryChair`,
  `src/fleet/recoveryChair.ts`); each look reads the pin before it lists the app, so a stale listing never pairs
  with a later pin. A refused spawn, or a chair that ended before it took the pin, has its board row closed and falls
  back to the vendor's next passing plan, then the other vendor's; the result keeps each reason. A chair seen
  holding the pin before it ended is `lost`: its run is a supervisor's own, so its row is left and nothing opens
  after it. The pass keeps no pin history, so one that takes and loses the pin between two looks, then ends,
  reads `ended`. A
  restarted chair is looked at once more as the pass ends, and is `lost` if it has since ended or the pin moved off
  it, or `starting` if the app cannot be asked. A spawn that exits non-zero but leaves its seat open, its pickup not
  proven, is watched as an open chair. A spawn whose ledger names no open seat is checked against the app before it
  counts as refused, since that ledger write is best-effort: a running session under the doc's slug is watched as the
  chair, and when the app cannot be asked the restart is `starting` and nothing more opens. The chair is read again
  right before each open, so one that came up during the checks is reported as running and nothing opens beside it. A
  chair still running at the deadline is `starting`, and nothing opens beside it. A restart starts only if five
  minutes of the pass remain (`RECOVERY_RESTART_MS`, `src/fleet/recoveryRestart.ts`).

## The result

One JSON line, `schemaVersion` 2: an overall `status` (`passed`, `partial`, `failed` or `infrastructure-failed`),
one entry per vendor naming the plan it answered on or why it did not start, the plans not tried with each reason,
every attempt in order, the one sign-in command when that is the fix, and `chair`: `live`, `restarted`, `starting`
or `not-restarted`, its reason, and every chair the press opened or tried to, in order (`FleetRecoveryResult`,
`src/fleet/recoveryCheck.ts`). A down chair no plan restarted has a reason opening `no supervisor is running`
(`NO_SUPERVISOR`), the plain state where the app already shows it — reason text, never a new outcome, since an
installed app reads the outcome strictly.

## Recovery in the desktop app

- **Pressed, or once per outage.** The menu bar's Recovery item and the Sessions page's Recovery button run this verb
  as the app's child (`recoverFleet`, `desktop/src/fleetProcess.ts`), bounded at fourteen minutes. The owner's
  ruling — an Update had ended the app-hosted chair and nothing brought it back for 27 hours — is that
  recovery is automatic: so the app also starts it itself, below. Nothing else does: not the app's launch, not a
  calendar.
- **Automatic, once per outage** (`desktop/src/chairRecoveryShell.ts`, decisions in `chairRecoveryAutomation.ts`).
  Every half minute the app runs `fleet chair --json` (`src/cli/commands/fleet/chairRun.ts`): the same verdict this
  pass reads first, with no reap, takeover gate or lock, keyed on the host and the pin rather than `fleet health`'s
  colours, which read the Slack loop and keep-alive too. A down reading carries an outage key — `app:<session>`,
  `cmux:<workspace id>` or `no-pin`. Two down readings in a row with the same key reserve ONE attempt for that key, saved to
  `userData/chair-recovery.json` before the pass starts, so a hand-off in flight (which reads `booting`) is not raced
  and neither a restart nor a successor that never takes the pin starts a second. Every key's attempt is kept until a live reading, so keys that
  alternate never start a second pass for one. A cmux read run from inside a cmux seat stamps its call and, on a timeout, declines the
  dialog like any seat's; the app runs it from outside. A pass already running counts as the outage's attempt; one another process holds the lock for (exit 4)
  re-arms it. An attempt reserved when the app stopped reads failed and is not retried. The menu bar's chair lines
  show the reading and what the attempt came to; after that, Recovery is the owner's press. `supervisor hand-off
hold` does not stop it: that holds a live chair's hand-off, and a down chair has none. A Codex pin reads unknown,
  so nothing starts over it. A test instance runs none of it (`desktop/src/e2eMode.ts`).
- **One pass at a time.** Both presses and the automatic start go through one press step (`stepFleetRecovery`,
  `desktop/src/fleetRecoveryCheck.ts`), so any start while a check runs starts nothing; the item is disabled and the
  button absent until it ends.
- **The one app child that causes model sessions.** Every one is a visible card in the app: the throwaway checks,
  and a restarted chair, which the owner can watch and stop like any other. The no-headless gate recognises exactly
  this call, from `desktop/` alone, by the owner's ruling (rule 2).
- **What it shows.** The Sessions page reads the one stdout line and opens on the supervisor: running, restarted,
  starting or not restarted, with why, then each plan or vendor a restart fell back from, with its reason
  (`desktop/src/fleetRecoveryChair.ts`). Then, per vendor, whether it started a session, the plan, and the reason
  when not, then the sign-in command when that is the fix. A timeout, a line it cannot read or a verb that never
  printed one says no success was recorded. The state is memory only, so the app opens on "not run since the app
  opened".

## What it does not do, stated

- **It runs no check at launch, and starts itself only for a down supervisor, once per outage.** No seat is
  reseated, and a supervisor the one automatic pass left down waits for a press.
- **A cmux chair reads unknown from the app only when cmux's AppleScript read fails too**: Automation consent
  refused, cmux not running, a cmux hung past the read's bound, or a workspace it omits whose session cannot be
  measured. Then the press restarts nothing over it. A
  successor starting in cmux, rather than the app, is not seen as starting.
- **Only a restart over a recorded cmux chair needs cmux.** The pin record alone names the supervisor; cmux's pin
  flag is display, so a flag cmux restored on relaunch, or one set by hand, names nobody and blocks nothing. With no
  record, the successor's bare `cmux pin` records its app session without reading cmux
  (`src/cli/commands/cmux/pinApp.ts`); over an app record, takeover resolves the predecessor through the app alone
  (`src/cli/commands/cmux/takeoverHosts.ts`). Over a cmux record the card takes the pin once cmux's AppleScript
  inventory, read whole, lists no such workspace and the recorded session is measured not running: a gone chair
  needs no cmux call to replace. A workspace still listed, a session still running, or a read that fails refuses,
  since a live cmux chair can be neither located nor closed from the app. Every verb that moves the seat holds one
  supervisor-pin lock from its read to its write (`src/supervisor/pinLock.ts`); a pin made from another home never
  asks for it.
- **A restart's launch is not bounded by the pass's deadline.** The five-minute gate decides only whether one
  starts. Its open then runs the Claude credential gate (one repair per refused plan), the app's prepare and its
  delivery, each on its own bound, so a late restart over a slow repair can run the verb into the app's
  fourteen-minute kill.
- **A pass proves one turn, on the plan that answered, at that moment.** A plan the ranker placed later is not
  proven.
