# Stage-2 debt, and the chair the app can hold

Child of [the session harness](../session-harness.md) § "Which verbs go through it".

## The raw cmux operations

The host surface forwards cmux's raw operations unchanged (`CmuxHostRawOperations`): screen reads and grids, the
process tree and `workspaceTop`, a raw `sendLine` and `submitComposer`, pin, rename, close and the strict listings;
beside it, `CmuxHostReach`'s `reachSession`, which never interrupts and keeps cmux's own error so a talk delivery can
still tell a keystroke that may have landed from one that did not. Each is cmux-only, reachable only over a
connection the seam opened, and is what a second implementation has to answer before it can stand behind these
verbs. Stage 1 is done: no caller outside the seam constructs a client.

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
