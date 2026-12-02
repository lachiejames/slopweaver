/*
 * A Messenger card's conversation as the control plane keeps it: which turns it accepts under a caller key, which
 * prose it attributes to a turn and which it drops, how it closes, and what a read past a cursor answers once the
 * bounded window has dropped events.
 */
import { describe, expect, it } from "vitest";

import {
  acceptConversationTurn,
  CONVERSATION_LOG_MAX_BYTES,
  CONVERSATION_LOG_MAX_EVENTS,
  CONVERSATION_MAX_TURNS,
  type ConversationLog,
  conversationHasNews,
  conversationKnowsTurn,
  conversationOnAgentText,
  conversationOnClosed,
  conversationOnDelta,
  conversationOnTurnEnded,
  conversationOnTurnSent,
  conversationTextDigest,
  EMPTY_CONVERSATION,
  readConversation,
} from "../../src/conversationLog";
import { CONVERSATION_DELTA_MAX_CHARS, CONVERSATION_TEXT_MAX_CHARS } from "../../src/conversationWire";

const AT = "2026-12-02T01:00:00.000Z";

function started({ conversation, turnId }: { conversation: ConversationLog; turnId: string }): ConversationLog {
  return conversationOnTurnSent({ atIso: AT, clientTurnId: `key-${turnId}`, conversation, text: "hello", turnId });
}

/** The kinds and texts of every event held, in order: what a reader of the whole conversation would see. */
function shape({ conversation }: { conversation: ConversationLog }): readonly string[] {
  return conversation.events.map((event) => {
    switch (event.kind) {
      case "turn-started":
      case "agent-text-delta": {
        return `${String(event.seq)} ${event.kind} ${event.turnId} ${event.text}`;
      }
      case "turn-ended": {
        return `${String(event.seq)} ${event.kind} ${event.turnId} ${event.stopReason}`;
      }
      case "failure": {
        return `${String(event.seq)} ${event.kind} ${String(event.turnId)} ${event.message}`;
      }
      case "closed": {
        return `${String(event.seq)} ${event.kind} ${event.reason}`;
      }
      default: {
        const never: never = event;
        return never;
      }
    }
  });
}

describe("acceptConversationTurn", () => {
  const digest = conversationTextDigest({ text: "hello" });

  it("remembers a new key, answers a repeat with the turn already accepted, and refuses the key for other text", () => {
    const first = acceptConversationTurn({
      clientTurnId: "k1",
      conversation: EMPTY_CONVERSATION,
      textDigest: digest,
      turnId: "t1",
    });
    expect(first.kind).toBe("new");
    const remembered = (first as Extract<typeof first, { kind: "new" }>).conversation;
    expect(conversationKnowsTurn({ conversation: remembered, turnId: "t1" })).toBe(true);
    expect(
      acceptConversationTurn({ clientTurnId: "k1", conversation: remembered, textDigest: digest, turnId: "t2" }),
    ).toEqual({ kind: "repeat", turnId: "t1" });
    expect(
      acceptConversationTurn({
        clientTurnId: "k1",
        conversation: remembered,
        textDigest: conversationTextDigest({ text: "other" }),
        turnId: "t2",
      }),
    ).toEqual({ kind: "conflict" });
  });

  it("takes no new key once it remembers as many as it may, but still answers a repeat", () => {
    const accepted = Array.from({ length: CONVERSATION_MAX_TURNS }, (_, index) => ({
      clientTurnId: `k${String(index)}`,
      textDigest: digest,
      turnId: `t${String(index)}`,
    }));
    const full: ConversationLog = { ...EMPTY_CONVERSATION, accepted };
    expect(
      acceptConversationTurn({ clientTurnId: "fresh", conversation: full, textDigest: digest, turnId: "x" }),
    ).toEqual({ kind: "full" });
    expect(acceptConversationTurn({ clientTurnId: "k0", conversation: full, textDigest: digest, turnId: "x" })).toEqual(
      {
        kind: "repeat",
        turnId: "t0",
      },
    );
  });

  it("remembers a turn's text by its digest, never the text", () => {
    const first = acceptConversationTurn({
      clientTurnId: "k1",
      conversation: EMPTY_CONVERSATION,
      textDigest: digest,
      turnId: "t1",
    });
    expect((first as Extract<typeof first, { kind: "new" }>).conversation.accepted).toEqual([
      { clientTurnId: "k1", textDigest: digest, turnId: "t1" },
    ]);
    expect(digest).toBe("06e44dc1b95c469f43aaccb49e93c36827626266eed5575eced74af9a016c9cd");
  });

  it("tells two texts apart that differ only in a lone surrogate, so the key is refused rather than repeated", () => {
    const remembered = acceptConversationTurn({
      clientTurnId: "k1",
      conversation: EMPTY_CONVERSATION,
      textDigest: conversationTextDigest({ text: "\ud800x" }),
      turnId: "t1",
    });
    const conversation = (remembered as Extract<typeof remembered, { kind: "new" }>).conversation;
    expect(
      acceptConversationTurn({
        clientTurnId: "k1",
        conversation,
        textDigest: conversationTextDigest({ text: "\ud801x" }),
        turnId: "t2",
      }),
    ).toEqual({ kind: "conflict" });
  });
});

describe("the conversation's events", () => {
  it("attributes streamed prose to the running turn, separates its text blocks, and ends it", () => {
    let conversation = started({ conversation: EMPTY_CONVERSATION, turnId: "t1" });
    conversation = conversationOnDelta({ atIso: AT, conversation, text: "Hel" });
    conversation = conversationOnDelta({ atIso: AT, conversation, text: "lo." });
    conversation = conversationOnAgentText({ atIso: AT, conversation, text: "Hello." });
    conversation = conversationOnDelta({ atIso: AT, conversation, text: "Done." });
    conversation = conversationOnAgentText({ atIso: AT, conversation, text: "Done." });
    conversation = conversationOnTurnEnded({ atIso: AT, conversation, stopReason: "end_turn" });
    expect(shape({ conversation })).toEqual([
      "1 turn-started t1 hello",
      "2 agent-text-delta t1 Hel",
      "3 agent-text-delta t1 lo.",
      "4 agent-text-delta t1 \n\nDone.",
      "5 turn-ended t1 end_turn",
    ]);
    expect(conversation.active).toBeUndefined();
  });

  it("drops prose that arrives with no conversation turn running: a launch instruction's answer, a verb's message", () => {
    let conversation = conversationOnDelta({ atIso: AT, conversation: EMPTY_CONVERSATION, text: "bootstrap" });
    conversation = conversationOnAgentText({ atIso: AT, conversation, text: "bootstrap" });
    conversation = conversationOnTurnEnded({ atIso: AT, conversation, stopReason: "end_turn" });
    expect(conversation.events).toEqual([]);
    expect(conversation.nextSeq).toBe(1);
  });

  it("keeps a block's whole text when none of it streamed, so a worker that sends no deltas loses no prose", () => {
    let conversation = started({ conversation: EMPTY_CONVERSATION, turnId: "t1" });
    conversation = conversationOnAgentText({ atIso: AT, conversation, text: "One." });
    conversation = conversationOnAgentText({ atIso: AT, conversation, text: "Two." });
    expect(shape({ conversation }).slice(1)).toEqual(["2 agent-text-delta t1 One.", "3 agent-text-delta t1 \n\nTwo."]);
  });

  it("splits prose longer than one event carries into pieces that join back to it", () => {
    const long = "y".repeat(CONVERSATION_DELTA_MAX_CHARS * 2 + 7);
    const conversation = conversationOnDelta({
      atIso: AT,
      conversation: started({ conversation: EMPTY_CONVERSATION, turnId: "t1" }),
      text: long,
    });
    const pieces = conversation.events.slice(1).map((event) => (event.kind === "agent-text-delta" ? event.text : ""));
    expect(pieces.map((piece) => piece.length)).toEqual([
      CONVERSATION_DELTA_MAX_CHARS,
      CONVERSATION_DELTA_MAX_CHARS,
      7,
    ]);
    expect(pieces.join("")).toBe(long);
  });

  it("never splits a surrogate pair across two pieces", () => {
    const text = `${"a".repeat(CONVERSATION_DELTA_MAX_CHARS - 1)}😀tail`;
    const conversation = conversationOnDelta({
      atIso: AT,
      conversation: started({ conversation: EMPTY_CONVERSATION, turnId: "t1" }),
      text,
    });
    const pieces = conversation.events.slice(1).map((event) => (event.kind === "agent-text-delta" ? event.text : ""));
    expect(pieces).toEqual(["a".repeat(CONVERSATION_DELTA_MAX_CHARS - 1), "😀tail"]);
  });

  it("closes once: a running turn ends interrupted after the failure that ended it, and closed is the last event", () => {
    let conversation = started({ conversation: EMPTY_CONVERSATION, turnId: "t1" });
    conversation = conversationOnClosed({
      atIso: AT,
      conversation,
      failure: "worker died",
      reason: "the session failed",
    });
    conversation = conversationOnClosed({ atIso: AT, conversation, failure: undefined, reason: "stopped" });
    conversation = conversationOnDelta({ atIso: AT, conversation, text: "late" });
    expect(shape({ conversation })).toEqual([
      "1 turn-started t1 hello",
      "2 failure t1 worker died",
      "3 turn-ended t1 interrupted",
      "4 closed the session failed",
    ]);
    expect(conversation.closed).toBe(true);
  });

  it("closes with no turn running as one closed event, its failure naming no turn", () => {
    const conversation = conversationOnClosed({
      atIso: AT,
      conversation: EMPTY_CONVERSATION,
      failure: "boom",
      reason: "the session failed",
    });
    expect(shape({ conversation })).toEqual(["1 failure undefined boom", "2 closed the session failed"]);
  });
});

describe("readConversation", () => {
  const twoTurns = (() => {
    let conversation = started({ conversation: EMPTY_CONVERSATION, turnId: "t1" });
    conversation = conversationOnTurnEnded({ atIso: AT, conversation, stopReason: "end_turn" });
    return started({ conversation, turnId: "t2" });
  })();

  it("answers the events past the cursor and the cursor to read from next", () => {
    expect(readConversation({ after: 1, conversation: twoTurns })).toEqual({
      cut: null,
      events: twoTurns.events.slice(1),
      nextAfter: 3,
    });
    expect(readConversation({ after: 3, conversation: twoTurns })).toEqual({ cut: null, events: [], nextAfter: 3 });
    expect(conversationHasNews({ after: 3, conversation: twoTurns })).toBe(false);
    expect(conversationHasNews({ after: 2, conversation: twoTurns })).toBe(true);
  });

  it("starts over from the oldest held event for a cursor past the newest, which a restarted log cannot hold", () => {
    expect(readConversation({ after: 40, conversation: twoTurns })).toEqual({
      cut: null,
      events: twoTurns.events,
      nextAfter: 3,
    });
  });

  it("has news for any cursor once closed, so a read never waits on a conversation that is over", () => {
    const closed = conversationOnClosed({ atIso: AT, conversation: twoTurns, failure: undefined, reason: "stopped" });
    expect(conversationHasNews({ after: closed.nextSeq - 1, conversation: closed })).toBe(true);
  });

  it("answers a cursor at a closed log's newest event with its closed event, so the read that answers at once is never empty", () => {
    const closed = conversationOnClosed({ atIso: AT, conversation: twoTurns, failure: undefined, reason: "stopped" });
    expect(shape({ conversation: closed })).toEqual([
      "1 turn-started t1 hello",
      "2 turn-ended t1 end_turn",
      "3 turn-started t2 hello",
      "4 turn-ended t2 interrupted",
      "5 closed stopped",
    ]);
    expect(readConversation({ after: 5, conversation: closed })).toEqual({
      cut: null,
      events: [{ atIso: AT, kind: "closed", reason: "stopped", seq: 5 }],
      nextAfter: 5,
    });
    expect(readConversation({ after: 4, conversation: closed }).events.map((event) => event.seq)).toEqual([5]);
    expect(readConversation({ after: 3, conversation: twoTurns })).toEqual({ cut: null, events: [], nextAfter: 3 });
  });

  it("drops the oldest whole events past the event bound, and a read from before them says how many", () => {
    let conversation = started({ conversation: EMPTY_CONVERSATION, turnId: "t1" });
    for (let index = 0; index < CONVERSATION_LOG_MAX_EVENTS + 9; index += 1) {
      conversation = conversationOnDelta({ atIso: AT, conversation, text: "x" });
    }
    expect(conversation.events.length).toBe(CONVERSATION_LOG_MAX_EVENTS);
    expect(conversation.events[0]!.seq).toBe(11);
    const read = readConversation({ after: 0, conversation });
    expect(read.cut).toEqual({ beforeSeq: 11, droppedEvents: 10 });
    expect(read.events.length).toBe(128);
    expect(read.nextAfter).toBe(138);
    expect(readConversation({ after: 11, conversation }).cut).toBeNull();
  });

  it("drops the oldest whole events past the byte bound, holding at most that many serialised bytes", () => {
    let conversation = EMPTY_CONVERSATION;
    for (let index = 0; index < 40; index += 1) {
      conversation = conversationOnTurnSent({
        atIso: AT,
        clientTurnId: `k${String(index)}`,
        conversation,
        text: "z".repeat(CONVERSATION_TEXT_MAX_CHARS),
        turnId: `t${String(index)}`,
      });
    }
    const bytes = conversation.events.reduce((sum, event) => sum + Buffer.byteLength(JSON.stringify(event)), 0);
    expect(bytes).toBe(conversation.heldBytes);
    expect(bytes).toBeLessThanOrEqual(CONVERSATION_LOG_MAX_BYTES);
    expect(conversation.events.at(-1)!.seq).toBe(conversation.nextSeq - 1);
    expect(readConversation({ after: 0, conversation }).cut!.droppedEvents).toBe(conversation.events[0]!.seq - 1);
  });
});
