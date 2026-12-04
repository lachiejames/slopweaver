# Session harness lifetime tripwires

Two properties hold over a session's whole life on either harness, cmux or the desktop app, because they are composed
into the seam rather than into any one verb: `guardedSessionHarness` (`src/sessionHarness/openPullRequestGuard.ts`)
wraps the message arrows around the open-PR guard, and every caller that messages, closes or parks goes through it.
The seam itself is [the session harness](../session-harness.md).

## No close over an open pull request

**A session cannot close with its run's own pull request open and nothing waking on its checks.**
`openPullRequestGuardedHarness` (`src/sessionHarness/openPullRequestGuard.ts`) decorates `close`, `park` and the app
card's `pressStop` on any implementation, OUTSIDE the recorder, so a held close never touches the ledger:
`guard → recorder → implementation`. A card Stop ends the session whatever its close verb answers, so a `cmux close
--via-card` press is judged before it is made and refused as `STOP_PRESS_HELD`; the owner's own click is not.
It names the session's board row off its open ledger row (a slug the board holds no doc for, such as a Recovery
session's, is a label, not a run), clears a run parked now, and otherwise asks `session close-done`'s own question,
`ownPullRequestKeep`: an open pull request, or a read (ledger, journal, GitHub) that does not answer, holds it as
`open-pull-request`, naming it. No hatch: land it, or park with a wake. `openPullRequestGuardCallers.test.ts` names
every file closing, parking or pressing Stop through the seam and where its guard is composed; `cmux takeover` is the one exempt
caller, because a takeover moves the seat to its successor rather than ending it.

A run parked now is cleared whatever its wake. `handover park` itself refuses a park on the run's own open pull
request unless it waits on that pull request's checks, and its `park-own-landing` hatch is where a park held on a
person rather than CI is let through; this guard does not second-guess a park that verb journalled.

## A message travels only the supervisor's arrows

**Only the supervisor messages a session; a session reports with SendMessage, and the supervisor relays.**
`messageArrowGuardedHarness` (`src/sessionHarness/messageArrowGuard.ts`) decorates `message` outside the open-PR
guard. The verdict (`messageArrowVerdict`, `messageArrows.ts`) is pure, and its rows run in order:

- an unreadable pin holds everything, since neither end's role can be said;
- a session to its own box sends;
- the pinned chair, by the record or by cmux's pinned `/slopweaver:supervisor` title, is held as a target for
  everyone else, because text typed there reads as the owner's own;
- a process in no session (the owner's terminal) sends;
- an app claim the app will not vouch for (`session.origin`) holds;
- the pinned chair sends;
- any other session-to-session line holds as `MESSAGE_ARROW_HELD`.

The caller is the cmux workspace id or the vouched app session, matched against the strict pin by host as well as
id. A subagent shares its parent's session id, so the PreToolUse `cmux send` guard keys on the payload's `agent_id`
and treats a subagent as never the chair.

**A line reaches an app chair only from that chair's own courier.** The self-message row is what lets it through:
`talk courier`, admitted only inside the app session the pin record names, which the app vouches for, sends to its own `app:<id>` through
this guarded harness, delivered `later` (`src/talk/appChairDelivery.ts`). Every other arrow into an app chair holds
— a console's `talk wake-chair`, a worker — so `talk relay` never types into one itself: it holds every relay for
the courier's batch before it claims a delivery ([relay courier](../../skills/supervisor/reference/relay-courier.md)).
