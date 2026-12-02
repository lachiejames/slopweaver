/**
 * The CLI's copy of the conversation wire: the four requests and three answers a Messenger card speaks are told apart
 * from every other kind and from one with a field past its bound, and a long note is cut to its bound.
 */
import { describe, expect, it } from "vitest";

import {
  boundedConversationNote,
  CONVERSATION_NOTE_MAX_CHARS,
  isConversationRequest,
  isConversationResponse,
} from "../../../sessionHarness/conversationWire.js";

describe("isConversationRequest", () => {
  it("takes each of the four requests within its bounds", () => {
    expect(
      [
        { clientTurnId: "k1", kind: "conversation.turn.start", sessionId: "0b5e", text: "what broke?" },
        { after: 0, kind: "conversation.events.read", sessionId: "0b5e", waitMs: 25_000 },
        { kind: "conversation.history.read", sessionId: "0b5e" },
        { kind: "conversation.turn.stop", sessionId: "0b5e", turnId: "t1" },
      ].map((value) => isConversationRequest({ value })),
    ).toEqual([true, true, true, true]);
  });

  it("refuses another kind, a missing session, blank text, a wait past the bound and an empty turn id", () => {
    expect(
      [
        { kind: "message", sessionId: "0b5e", text: "hi" },
        { kind: "conversation.history.read" },
        { clientTurnId: "k1", kind: "conversation.turn.start", sessionId: "0b5e", text: "   " },
        { after: 0, kind: "conversation.events.read", sessionId: "0b5e", waitMs: 25_001 },
        { kind: "conversation.turn.stop", sessionId: "0b5e", turnId: "" },
      ].map((value) => isConversationRequest({ value })),
    ).toEqual([false, false, false, false, false]);
  });
});

describe("isConversationResponse", () => {
  it("takes each of the three answers, and refuses a disposition the wire does not name", () => {
    expect(
      [
        { clientTurnId: "k1", disposition: "queued", kind: "conversation.turn-accepted", turnId: "t1" },
        { cut: null, events: [], kind: "conversation.events", nextAfter: 0 },
        { disposition: "already-ended", kind: "conversation.turn-stopped", turnId: "t1" },
        { clientTurnId: "k1", disposition: "sent", kind: "conversation.turn-accepted", turnId: "t1" },
        { kind: "pong" },
      ].map((value) => isConversationResponse({ value })),
    ).toEqual([true, true, true, false, false]);
  });
});

describe("boundedConversationNote", () => {
  it("keeps a short note and cuts a long one to the bound, ending in an ellipsis", () => {
    const cut = boundedConversationNote({ text: "x".repeat(CONVERSATION_NOTE_MAX_CHARS + 10) });
    expect([boundedConversationNote({ text: "end_turn" }), cut.length, cut.slice(-2)]).toEqual([
      "end_turn",
      CONVERSATION_NOTE_MAX_CHARS,
      "x…",
    ]);
  });
});
