# The Messenger conversation

Part of [the session harness](../session-harness.md).

A typed Messenger on Claude talks to a Claude card the desktop app hosts, where the owner can watch and stop it as it
runs (rule 2). No headless model stands behind it. The card is an ordinary app session launched with
`purpose: "messenger"` (`launchSpecWire.ts`). That one field gives it a conversation: the owner's turns, and the
card's answer streamed as it is written. A card launched without it has none, and every conversation request to it
is refused `CONVERSATION_UNSUPPORTED`.

## The verbs

| Verb                                                                     | What it does                                                                                                                           |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `cmux send <text> --workspace app:<id> --harness app --message-id <key>` | Opens the owner's turn and prints `{clientTurnId, turnId, disposition}`. A retry under the same key returns the turn already accepted. |
| `cmux follow app:<id> --harness app [--after <seq>]`                     | Prints every event past the cursor as one JSON object per line, holding each read open, until the card closes.                         |
| `cmux follow app:<id> --harness app --history`                           | Prints everything the card still holds, once.                                                                                          |
| `cmux stop app:<id> --harness app --turn-id <id>`                        | Stops that turn and leaves the card open. It answers `requested` or `already-ended`.                                                   |

`cmux close` still ends the whole card. The Messenger page's adapter reads this JSON, not a person.

**Only the owner's own terminal may open or stop a turn.** A turn is the owner's words, so a call from inside any
session is refused before the turn request is sent. That includes the supervisor's own session, a session whose claim
did not verify, and a Claude Code or Codex session outside cmux and the app (`appConversation.ts`'s
`conversationCallerRefusal`). A follow only reads, so it asks nothing of its caller. The check reads the environment,
never an authentication: a process naming no session reads as the owner's terminal. The check runs in the CLI only;
the app's socket does not enforce it, so a process that writes the request to the socket itself is not refused.

## The protocol

Four requests, added without a version bump. An app built before them answers `BAD_REQUEST`, and the verbs report
that as an app to update rather than starting anything.

- `conversation.turn.start {sessionId, clientTurnId, text}` returns `conversation.turn-accepted`. The disposition is
  `started` when the card was idle, `queued` behind a running turn, or `already-accepted` for a repeat.
  - The same key with other text is refused `CLIENT_TURN_CONFLICT`.
  - Past 1,024 keys the card refuses `CONVERSATION_FULL`. It keeps a digest of each turn's text, never the text, to
    tell a repeat from a conflict.
- `conversation.events.read {sessionId, after, waitMs}` returns `conversation.events`. It answers at once when
  there are events past `after`. Otherwise it holds the read until the conversation moves or `waitMs` passes, at most
  25 seconds. Each answer carries at most 128 events. A closed card answers at once, and a cursor already at its
  `closed` event gets that event again, so a follow ends instead of asking forever.
- `conversation.history.read {sessionId}` is a read from the start.
- `conversation.turn.stop {sessionId, turnId}` interrupts the running turn. A turn still queued, or one the card
  never accepted, is refused `TURN_NOT_CURRENT`.

**The events** (`conversationWire.ts`). Each carries a rising `seq` and the instant the app received it.

| Event              | Carries                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `turn-started`     | the owner's text                                                                            |
| `agent-text-delta` | a piece of the answer, at most 2,000 characters                                             |
| `turn-ended`       | the stop reason: `end_turn`, `interrupted`, or `superseded` for a turn a newer one overtook |
| `failure`          | the session failed, naming the turn when one was running                                    |
| `closed`           | always last: the card was stopped or closed, or its session went                            |

## What the conversation keeps, and what it never does

- **Only the owner's turns and the card's own prose.**
  - The launch's bootstrap message is not a turn, so neither it nor its answer is kept.
  - Neither is a verb's message typed into the card.
  - A tool's name, input or output never enters.
  - A subagent's words never enter either: the worker forwards only text whose `parent_tool_use_id` is null.
- **Streamed once.** Only a messenger card's worker asks the SDK for partial messages
  (`includePartialMessages`). When a text block's deltas streamed, the finished block is not appended again. When
  none streamed, the finished block is kept whole. Blocks are joined with a blank line.
- **Bounded.** The newest 256 events, within 512 KiB, are kept; whole events are dropped oldest first. A read from a
  cursor the window has passed carries `cut {beforeSeq, droppedEvents}`, and `follow` prints it as its own line
  before the events. A reader shows the loss and never treats the window as the whole conversation.
- **In memory, in this run of the app.** A restarted app starts every conversation again, as it does its usage and
  picture.

## Who drives it: `talk messenger` and the Messenger page

`slopweaver talk messenger [--json]` picks who answers the Messenger box, once per open:

- **ChatGPT first.** It takes the same seat decision `talk offer` takes, and when a register row may pay it composes
  exactly what `talk offer --typed --json` prints, under `"arm":"chatgpt"`.
- **Claude only when no row may pay**: the decision refused the seat (`SEAT_REFUSED`) or routed nowhere
  (`UNROUTED`). An unreadable register (`REGISTER_UNREADABLE`) is a refusal, never a reason to switch, and nothing
  that failed after a row was picked falls through to Claude either (`src/talk/messengerArm.ts`).
- **The Claude card is one card, reused.** Under one lock held for the user across every home, since there is one
  app per user, it lists the app's cards and reuses the newest
  whose ledger key is `talk-messenger:owner`, untouched, whatever model it runs. Only when none is live does it open
  one: titled `Messenger`, the `supervisor` template, `opus` at `high`, in the serving repository's declared main
  checkout, `purpose: "messenger"`, through the recording launcher and never `cmux spawn`, so no handover row is
  written. A launch that may have opened a card says so (`sessionMayBeOpen`) and is never retried in the same run.
  It then prints the card's held history under `"arm":"claude"`. It waits for nothing: the bootstrap turn is not a
  turn, so nothing polls for it to settle.

The page's half is `site/lib/claudeTypedConversation.ts`: each send is `cmux send --message-id`, the answer streams
through one bounded `cmux follow` child, and the events map onto the same stream a ChatGPT typed turn draws
(`site/lib/claudeConversationEvents.ts`). The page's history still comes from the call files (`talk thread --json`);
the card's history only primes a turn already running, so a finished answer is journalled once, by the page that saw it
finish.

- **The page's Stop detaches, it never closes the card.** It stops the running turn (`cmux stop --turn-id`), ends the
  follow and closes the page's conversation; the card stays on screen for the next open. The card's own Stop is the
  other way round: the follow reads `closed` and the page's conversation ends with it.
- **Claude's tools run in the card, not the page.** The Claude arm offers the page no tools, no claim and no answer,
  and a draft edit anchored to its conversation is refused (`site/lib/talkCallRequest.ts`),
  so the page's relay gate (`site/lib/relayGate.ts`) sees none of what the card does; the card is visible and
  interruptible, and that is where its tool use is watched.
- **The desktop test instance stays on ChatGPT.** Its typed open still runs `talk offer --typed --test-instance e2e`,
  so a test never opens or reuses the owner's card.

## Limits, stated

- **A completed answer the page never saw is not backfilled.** If the console was down while the card finished a turn,
  that answer is in the card, never in a call file or on the page: nothing can prove which held entries a page
  already journalled, so the page takes none of them.
- **A cursor past the newest event restarts from the oldest one held**, so a reader that outlived an app restart
  re-reads rather than waiting on a `seq` that will never come.
