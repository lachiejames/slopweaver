# Stage-2 debt, and the chair the app can hold

Child of [the session harness](../session-harness.md) § "Which verbs go through it".

## The raw cmux operations

The host surface forwards cmux's raw operations unchanged (`CmuxHostRawOperations`): screen reads and grids, the
process tree and `workspaceTop`, a raw `sendLine` and `submitComposer`, pin, rename, close and the strict listings;
beside it, `CmuxHostReach`'s `reachSession`, which never interrupts and keeps cmux's own error so a talk delivery can
still tell a keystroke that may have landed from one that did not. Each is cmux-only, reachable only over a
connection the seam opened, and is what a second implementation has to answer before it can stand behind these
verbs. Stage 1 is done: no caller outside the seam constructs a client.

## With cmux quit

A cmux that is not running hosts no session, but "cmux lists nothing" and "cmux did not answer" are different facts,
so its failure stays a failure everywhere and is only FLAGGED (`inventoryProvesCmuxNotRunning`,
`src/sessionHarness/cmuxNotRunning.ts`). A verb that reports may say no cmux is running; a verb that acts keeps every
cmux row as it was, because a socket that failed to answer while cmux was up would otherwise close live seats. The
proof is narrow (`cmuxConnectFailureReason`, `src/cmux/errors.ts`): the connect itself failed `ENOENT` or
`ECONNREFUSED` before the socket ever opened, and no other candidate socket exists on disk that a live cmux could be
serving (`otherCmuxSocketCandidateExists`, `src/cmux/socketPath.ts`). That failure is `SOCKET_UNAVAILABLE` with
reason `not-running`; a reset after connecting, `EACCES`, `ENOTSOCK`, an access refusal or a timeout stays what it
was, since cmux may be running there.

- **Where it is read**: `cmux list` and `session watch`, which report, and `session close-done`, which keeps every cmux
  row open and sweeps only the app's. Nothing turns it into an empty list: the harness's `list` answers
  `HARNESS_UNAVAILABLE` flagged `notRunning`, the strict listings fail unchanged, so worktree prune and the chair gate never
  read it as absence. Chair recovery alone reads it as the chair absent (`recoveryCmuxChairPresence`,
  `src/fleet/recoveryChairReading.ts`), because a chair read as unknown starts no successor and the fleet sits
  chairless, and a `resolve` stays `HARNESS_UNAVAILABLE`, since worker liveness (`src/cmux/liveness.ts`)
  reads a not-found as a dead worker (the `dispatchOrphanSweep` replay).
- **What that makes work with cmux quit**, measured with cmux unreachable (a home without `~/.local/state/cmux`, and
  `CMUX_SOCKET_PATH=/tmp/no-cmux.sock`), where `cmux list`, `session close-done` and `session watch` each exited 1
  before: `cmux list` exits 0 empty, saying why; `session close-done`
  exits 0, keeps every cmux ledger row open and sweeps app rows as before; `session watch` reports the last committed fold and the app's seats and
  exits 0, saying no cmux is running; `fleet chair` reads a cmux-recorded chair down, so recovery starts a successor.
- **`session standing`** reads an app chair through the app, and a cmux chair its listing did not locate through
  cmux's strict word (`readChairForPin`), so it never reports an app chair unread for want of a cmux workspace.
- **A keystroke or create** whose connect nobody listened to was never written, so the socket retry sends it again
  (`src/cmux/socket.ts`); any other transport failure of one is still never replayed.

Residue: a cmux that crashed and has not yet relaunched reads `not-running` for that window. Its terminals died with
it, so the reading is true of the sessions. Only recovery acts on it, starting a successor for a chair that died with
cmux; `session close-done` keeps those rows until cmux answers again, and the chair gate refuses a cmux-recorded chair
as it always did.

## The supervisor pin, without a cmux pin

The raw pin is cmux's own display, and nothing in the app stands in for it: the supervisor is the session the
supervisor pin record names (`src/supervisor/authority.ts`). An app-hosted chair is recorded in the record's app arm
(`src/sessions/supervisorPin.ts`, the shared decision in `src/supervisor/pinPlan.ts`). A cmux record reads exactly as
it always did, so no record is migrated.

- **`cmux pin` inside an app session** records that session, reading and pinning nothing in cmux, so a cmux flag
  with no record behind it never blocks it. The app must first vouch for
  it: the verb sends `session.origin` with the app session id the app set in its environment
  (`SLOPWEAVER_APP_SESSION_ID`) and the vendor session id it runs as, and the app answers only when that app session
  runs exactly that vendor session (`src/sessionHarness/appSessionOrigin.ts`, `desktop/src/sessionOrigin.ts`).
- **`cmux takeover`** hands the seat across either host (`src/cli/commands/cmux/takeoverHosts.ts`), and closes an app
  predecessor only through the harness, never through cmux and never by a kill. A **gone** predecessor, a pin record
  whose host no longer holds the session (cmux no longer lists the workspace, or the app answers
  `SESSION_NOT_FOUND`), is taken over too: it pairs to the ONE open ledger row carrying the record's exact id, its
  run must still read terminal (a chair that died mid-run gets there by `handover reap`'s `orphaned`, never by its
  host's silence), and step 5 ends that row instead of closing anything (`src/supervisor/gonePredecessor.ts`).
  Before this a dead chair's record deadlocked the seat: takeover found no predecessor and `cmux pin` refused the
  record.
- **The chair gate** reads an app chair through the app, and a cmux chair as the session the record names, located
  by the record's workspace and matched by session id; either way it judges that one session's transcript. An app
  that does not answer is `app-chair-unread`, which never opens the cmux-silent caller-only pass. A chair the app
  ANSWERS it no longer hosts (its whole list lacks the session, or lists it `closed`), or a recorded cmux workspace the
  strict inventory no longer lists, is `gone-chair`: the gate then judges the session running the verb in its place,
  so a recovering chair arms its sweep before the pin moves (`src/supervisor/chairGate.ts`).
- **`handover claim`** reads the same app list for a Codex holder dispatched into an app session: the holder is
  `dead`, claimable with no `--force`, only when the app does not host that session AND the session ledger closed it
  after the holder launched (`src/handover/writerLiveness.ts`). Every other surface, the reaper included, reads no
  app witness, so a Codex holder stays `unknown` there.

**Residue, stated.** The origin check shows the caller holds both ids, not that no other process run by the same
user rewrote both. A same-user process that sets both can claim to be the session.
