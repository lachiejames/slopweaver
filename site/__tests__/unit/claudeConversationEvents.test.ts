/*
 * The Claude card's events mapped onto the page's typed stream, over literal sequences: a whole turn, deltas split
 * across reads, a blank answer, an interrupted and a superseded turn, a failure before the end, a cut, and the two
 * journal-once cases — a finished turn in the card's past sends the page nothing, and a turn running across the open
 * is shown and finished once.
 */
import { describe, expect, it } from "vitest";

import {
  type ClaudeConversationState,
  claudeItemIdOf,
  emptyClaudeConversation,
  primeClaudeConversation,
  reduceClaudeConversationItem,
} from "../../lib/claudeConversationEvents";
import type { ClaudeConversationEvent, ClaudeFollowItem } from "../../lib/claudeConversationWire";
import type { PlanCallEvent } from "../../lib/planCallContract";

/** The conversation's open; an event at or past it is live. */
const OPEN_MS = Date.parse("2026-12-03T10:00:00.000Z");
const PAST = "2026-12-03T09:59:59.000Z";
const LIVE = "2026-12-03T10:00:01.000Z";

/** Fold a list of follow items, collecting every page event. */
function fold({
  items,
  state = emptyClaudeConversation({ liveFromMs: OPEN_MS }),
}: {
  items: readonly ClaudeFollowItem[];
  state?: ClaudeConversationState;
}): { readonly state: ClaudeConversationState; readonly events: readonly PlanCallEvent[] } {
  let now = state;
  const events: PlanCallEvent[] = [];
  for (const item of items) {
    const step = reduceClaudeConversationItem({ item, state: now });
    now = step.state;
    events.push(...step.events);
  }
  return { events, state: now };
}

/** One event as a follow line. */
function ev({ event }: { event: ClaudeConversationEvent }): ClaudeFollowItem {
  return { event, kind: "event" };
}

const started = ({ seq, at = LIVE }: { seq: number; at?: string }): ClaudeFollowItem =>
  ev({ event: { atIso: at, clientTurnId: "m1", kind: "turn-started", seq, text: "what changed?", turnId: "t1" } });
const delta = ({ seq, text, at = LIVE }: { seq: number; text: string; at?: string }): ClaudeFollowItem =>
  ev({ event: { atIso: at, kind: "agent-text-delta", seq, text, turnId: "t1" } });
const ended = ({ seq, stopReason, at = LIVE }: { seq: number; stopReason: string; at?: string }): ClaudeFollowItem =>
  ev({ event: { atIso: at, kind: "turn-ended", seq, stopReason, turnId: "t1" } });

const ITEM = claudeItemIdOf({ turnId: "t1" });

describe("a live turn", () => {
  it("starts, streams whole-so-far across split reads, and ends with its whole answer then completed", () => {
    expect(
      fold({
        items: [
          started({ seq: 1 }),
          delta({ seq: 2, text: "Two " }),
          delta({ seq: 3, text: "things." }),
          ended({ seq: 4, stopReason: "end_turn" }),
        ],
      }).events,
    ).toEqual([
      { kind: "codex-turn", phase: "started", turnId: "t1" },
      { final: false, itemId: ITEM, kind: "written", text: "Two ", turnId: "t1" },
      { final: false, itemId: ITEM, kind: "written", text: "Two things.", turnId: "t1" },
      { final: true, itemId: ITEM, kind: "written", text: "Two things.", turnId: "t1" },
      { failure: null, kind: "codex-turn", phase: "completed", status: "completed", turnId: "t1" },
    ]);
  });

  it("writes nothing for a blank answer, and still completes", () => {
    expect(
      fold({ items: [started({ seq: 1 }), delta({ seq: 2, text: "  " }), ended({ seq: 3, stopReason: "end_turn" })] })
        .events,
    ).toEqual([
      { kind: "codex-turn", phase: "started", turnId: "t1" },
      { final: false, itemId: ITEM, kind: "written", text: "  ", turnId: "t1" },
      { failure: null, kind: "codex-turn", phase: "completed", status: "completed", turnId: "t1" },
    ]);
  });

  it("reads interrupted and superseded as interrupted, and any other reason as failed with it", () => {
    expect(
      ["interrupted", "superseded", "max_tokens"].map((stopReason) =>
        fold({ items: [started({ seq: 1 }), ended({ seq: 2, stopReason })] }).events.at(-1),
      ),
    ).toEqual([
      { failure: null, kind: "codex-turn", phase: "completed", status: "interrupted", turnId: "t1" },
      { failure: null, kind: "codex-turn", phase: "completed", status: "interrupted", turnId: "t1" },
      { failure: "max_tokens", kind: "codex-turn", phase: "completed", status: "failed", turnId: "t1" },
    ]);
  });

  it("fails the turn it saw start on a failure naming it, and ignores that turn's late events", () => {
    const failure = ev({ event: { atIso: LIVE, kind: "failure", message: "the session went", seq: 3, turnId: "t1" } });
    const folded = fold({
      items: [
        started({ seq: 1 }),
        delta({ seq: 2, text: "Partly" }),
        failure,
        ended({ seq: 4, stopReason: "end_turn" }),
      ],
    });
    expect([folded.events.slice(2), folded.state.activeTurnId]).toEqual([
      [
        { kind: "error", message: "the session went" },
        { failure: "the session went", kind: "codex-turn", phase: "completed", status: "failed", turnId: "t1" },
      ],
      undefined,
    ]);
  });

  it("sends a failure naming no turn as an error alone", () => {
    expect(
      fold({ items: [ev({ event: { atIso: LIVE, kind: "failure", message: "m", seq: 1, turnId: undefined } })] })
        .events,
    ).toEqual([{ kind: "error", message: "m" }]);
  });

  it("names what a cut dropped, and passes the card's close on", () => {
    expect(
      fold({
        items: [
          { beforeSeq: 9, droppedEvents: 4, kind: "cut" },
          ev({ event: { atIso: LIVE, kind: "closed", reason: "stopped by the owner", seq: 10 } }),
        ],
      }).events,
    ).toEqual([
      {
        kind: "error",
        message:
          "the Claude card dropped 4 event(s) before seq 9 before this page read them, so part of an answer may be missing here; the card itself still shows it",
      },
      { kind: "closed", reason: "the Claude card closed: stopped by the owner" },
    ]);
  });
});

describe("the card's past", () => {
  it("sends nothing for a turn that started and finished before the open, so no call file gets it twice", () => {
    const folded = fold({
      items: [
        started({ at: PAST, seq: 1 }),
        delta({ at: PAST, seq: 2, text: "Old answer." }),
        ended({ at: PAST, seq: 3, stopReason: "end_turn" }),
      ],
    });
    expect([folded.events, [...folded.state.completed]]).toEqual([[], ["t1"]]);
  });

  it("shows a turn running across the open from its first live event, and finishes it once", () => {
    const folded = fold({
      items: [
        started({ at: PAST, seq: 1 }),
        delta({ at: PAST, seq: 2, text: "Begun " }),
        delta({ seq: 3, text: "and done." }),
        ended({ seq: 4, stopReason: "end_turn" }),
        ended({ seq: 5, stopReason: "end_turn" }),
      ],
    });
    expect(folded.events).toEqual([
      { kind: "codex-turn", phase: "started", turnId: "t1" },
      { final: false, itemId: ITEM, kind: "written", text: "Begun and done.", turnId: "t1" },
      { final: true, itemId: ITEM, kind: "written", text: "Begun and done.", turnId: "t1" },
      { failure: null, kind: "codex-turn", phase: "completed", status: "completed", turnId: "t1" },
    ]);
  });

  it("finishes a turn whose whole text came before the open when only its end is live", () => {
    expect(
      fold({
        items: [
          started({ at: PAST, seq: 1 }),
          delta({ at: PAST, seq: 2, text: "All of it." }),
          ended({ seq: 3, stopReason: "end_turn" }),
        ],
      }).events,
    ).toEqual([
      { kind: "codex-turn", phase: "started", turnId: "t1" },
      { final: true, itemId: ITEM, kind: "written", text: "All of it.", turnId: "t1" },
      { failure: null, kind: "codex-turn", phase: "completed", status: "completed", turnId: "t1" },
    ]);
  });
});

describe("primeClaudeConversation", () => {
  const history = {
    cut: { beforeSeq: 5, droppedEvents: 4 },
    events: [
      { atIso: PAST, clientTurnId: "m1", kind: "turn-started", seq: 5, text: "q", turnId: "t1" },
      { atIso: PAST, kind: "agent-text-delta", seq: 6, text: "So far", turnId: "t1" },
    ],
    nextAfter: 6,
  } as const;

  it("takes a running turn into the state and sends nothing, the window's cut included", () => {
    const primed = primeClaudeConversation({ history, liveFromMs: OPEN_MS });
    expect([primed.events, primed.state.activeTurnId, [...primed.state.answers]]).toEqual([
      [],
      "t1",
      [["t1", "So far"]],
    ]);
  });

  it("sends the card's close when the history already holds it", () => {
    const closing = {
      ...history,
      events: [...history.events, { atIso: PAST, kind: "closed", reason: "gone", seq: 7 }],
      nextAfter: 7,
    } as const;
    expect(primeClaudeConversation({ history: closing, liveFromMs: OPEN_MS }).events).toEqual([
      { kind: "closed", reason: "the Claude card closed: gone" },
    ]);
  });
});
