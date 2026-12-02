/*
 * The Claude Messenger's verb output, read at the console's edge: every shape `talk messenger`, `cmux send`,
 * `cmux stop` and `cmux follow` print, and each malformed one refused with what it lacks. The bounds are pinned by
 * value against `src/sessionHarness/conversationWire.ts`, the file this one mirrors.
 */
import { describe, expect, it } from "vitest";

import {
  CONVERSATION_BATCH_MAX_EVENTS,
  CONVERSATION_DELTA_MAX_CHARS,
  CONVERSATION_NOTE_MAX_CHARS,
  CONVERSATION_TEXT_MAX_CHARS,
  isConversationEvent,
} from "../../../src/sessionHarness/conversationWire";
import {
  CLAUDE_DELTA_MAX_CHARS,
  CLAUDE_NOTE_MAX_CHARS,
  CLAUDE_READ_MAX_EVENTS,
  CLAUDE_TURN_TEXT_MAX_CHARS,
  conversationEventOf,
  conversationReadOf,
  followItemOf,
  messengerOpenOf,
  sendAcceptedOf,
  stopAcceptedOf,
} from "../../lib/claudeConversationWire";

const AT = "2026-12-03T00:00:00.000Z";

describe("the mirrored bounds", () => {
  it("equal the CLI wire's own", () => {
    expect([CLAUDE_TURN_TEXT_MAX_CHARS, CLAUDE_DELTA_MAX_CHARS, CLAUDE_NOTE_MAX_CHARS, CLAUDE_READ_MAX_EVENTS]).toEqual(
      [
        CONVERSATION_TEXT_MAX_CHARS,
        CONVERSATION_DELTA_MAX_CHARS,
        CONVERSATION_NOTE_MAX_CHARS,
        CONVERSATION_BATCH_MAX_EVENTS,
      ],
    );
  });

  it("read every event the CLI wire accepts, and refuse every one it refuses", () => {
    const samples: readonly unknown[] = [
      { atIso: AT, clientTurnId: "m1", kind: "turn-started", seq: 1, text: "hi", turnId: "t1" },
      { atIso: AT, kind: "agent-text-delta", seq: 1, text: "x".repeat(2_000), turnId: "t1" },
      { atIso: AT, kind: "agent-text-delta", seq: 1, text: "x".repeat(2_001), turnId: "t1" },
      { atIso: AT, kind: "failure", message: "m", seq: 1, turnId: "t1" },
      { atIso: AT, kind: "closed", reason: "r", seq: 0 },
      { atIso: AT, kind: "tool-use", seq: 1 },
    ];
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.map((value) => conversationEventOf({ value }) !== undefined)).toEqual(
      samples.map((value) => isConversationEvent(value)),
    );
  });
});

describe("conversationEventOf", () => {
  it("reads each of the five kinds", () => {
    expect([
      conversationEventOf({
        value: { atIso: AT, clientTurnId: "m1", kind: "turn-started", seq: 1, text: "hi", turnId: "t1" },
      }),
      conversationEventOf({ value: { atIso: AT, kind: "agent-text-delta", seq: 2, text: "Two", turnId: "t1" } }),
      conversationEventOf({ value: { atIso: AT, kind: "turn-ended", seq: 3, stopReason: "end_turn", turnId: "t1" } }),
      conversationEventOf({ value: { atIso: AT, kind: "failure", message: "boom", seq: 4 } }),
      conversationEventOf({ value: { atIso: AT, kind: "closed", reason: "stopped", seq: 5 } }),
    ]).toEqual([
      { atIso: AT, clientTurnId: "m1", kind: "turn-started", seq: 1, text: "hi", turnId: "t1" },
      { atIso: AT, kind: "agent-text-delta", seq: 2, text: "Two", turnId: "t1" },
      { atIso: AT, kind: "turn-ended", seq: 3, stopReason: "end_turn", turnId: "t1" },
      { atIso: AT, kind: "failure", message: "boom", seq: 4, turnId: undefined },
      { atIso: AT, kind: "closed", reason: "stopped", seq: 5 },
    ]);
  });

  it("refuses a seq below 1, an unknown kind, an overlong delta and a turn with no id", () => {
    expect([
      conversationEventOf({ value: { atIso: AT, kind: "closed", reason: "x", seq: 0 } }),
      conversationEventOf({ value: { atIso: AT, kind: "tool-use", seq: 1 } }),
      conversationEventOf({
        value: { atIso: AT, kind: "agent-text-delta", seq: 1, text: "x".repeat(2_001), turnId: "t1" },
      }),
      conversationEventOf({ value: { atIso: AT, kind: "turn-ended", seq: 1, stopReason: "end_turn", turnId: "" } }),
    ]).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe("conversationReadOf", () => {
  const closed = { atIso: AT, kind: "closed", reason: "r", seq: 2 };

  it("reads events, cursor and a cut", () => {
    expect(
      conversationReadOf({ value: { cut: { beforeSeq: 2, droppedEvents: 1 }, events: [closed], nextAfter: 2 } }),
    ).toEqual({ cut: { beforeSeq: 2, droppedEvents: 1 }, events: [{ ...closed }], nextAfter: 2 });
  });

  it("refuses events out of order, a cursor behind them, and more than one read carries", () => {
    expect([
      conversationReadOf({ value: { cut: null, events: [closed, { ...closed, seq: 1 }], nextAfter: 2 } }),
      conversationReadOf({ value: { cut: null, events: [closed], nextAfter: 1 } }),
      conversationReadOf({
        value: {
          cut: null,
          events: Array.from({ length: 129 }, (_, index) => ({ ...closed, seq: index + 1 })),
          nextAfter: 129,
        },
      }),
    ]).toEqual([undefined, undefined, undefined]);
  });
});

describe("followItemOf", () => {
  it("reads an event line and a cut line", () => {
    expect([
      followItemOf({
        line: JSON.stringify({ event: { atIso: AT, kind: "closed", reason: "r", seq: 9 }, kind: "event" }),
      })._unsafeUnwrap(),
      followItemOf({ line: JSON.stringify({ beforeSeq: 4, droppedEvents: 3, kind: "cut" }) })._unsafeUnwrap(),
    ]).toEqual([
      { event: { atIso: AT, kind: "closed", reason: "r", seq: 9 }, kind: "event" },
      { beforeSeq: 4, droppedEvents: 3, kind: "cut" },
    ]);
  });

  it("names what a line lacks", () => {
    expect([
      followItemOf({ line: "slopweaver: warning" })._unsafeUnwrapErr().code,
      followItemOf({ line: JSON.stringify({ kind: "event", event: { kind: "closed" } }) })._unsafeUnwrapErr().message,
      followItemOf({ line: JSON.stringify({ kind: "other" }) })._unsafeUnwrapErr().message,
    ]).toEqual([
      "NOT_JSON",
      "cmux follow printed JSON that carries no well-formed conversation event",
      "cmux follow printed JSON that carries no event or cut",
    ]);
  });
});

describe("sendAcceptedOf and stopAcceptedOf", () => {
  it("read the accepted turn and the stop", () => {
    expect([
      sendAcceptedOf({ out: '{"clientTurnId":"m1","turnId":"t1","disposition":"queued"}\n' })._unsafeUnwrap(),
      stopAcceptedOf({ out: '{"disposition":"already-ended","turnId":"t1"}\n' })._unsafeUnwrap(),
    ]).toEqual([
      { clientTurnId: "m1", disposition: "queued", turnId: "t1" },
      { disposition: "already-ended", turnId: "t1" },
    ]);
  });

  it("refuse an unknown disposition", () => {
    expect([
      sendAcceptedOf({ out: '{"clientTurnId":"m1","turnId":"t1","disposition":"maybe"}' })._unsafeUnwrapErr().message,
      stopAcceptedOf({ out: '{"disposition":"stopped","turnId":"t1"}' })._unsafeUnwrapErr().message,
    ]).toEqual([
      "cmux send printed JSON that carries no clientTurnId, turnId and disposition",
      "cmux stop printed JSON that carries no turnId and disposition",
    ]);
  });
});

describe("messengerOpenOf", () => {
  const history = { cut: null, events: [], nextAfter: 0 };
  const claude = {
    arm: "claude",
    history,
    ok: true,
    selectedBecause: { code: "UNROUTED", message: "no row may pay", route: "x" },
    session: { handle: "app:abc", reused: true, sessionId: "abc" },
  };

  it("reads the ChatGPT arm's offer as it was printed", () => {
    expect(
      messengerOpenOf({
        out: JSON.stringify({ arm: "chatgpt", offer: { surface: "typed" }, ok: true }),
      })._unsafeUnwrap(),
    ).toEqual({ arm: "chatgpt", offer: { surface: "typed" } });
  });

  it("reads the Claude arm's reason, card and history", () => {
    expect(messengerOpenOf({ out: JSON.stringify(claude) })._unsafeUnwrap()).toEqual({
      arm: "claude",
      history,
      selectedBecause: { code: "UNROUTED", message: "no row may pay" },
      session: { handle: "app:abc", reused: true, sessionId: "abc" },
    });
  });

  it("reads the verb's own refusal as one", () => {
    expect(
      messengerOpenOf({
        out: JSON.stringify({
          error: { code: "REGISTER_UNREADABLE", message: "the register is unreadable" },
          ok: false,
        }),
      })._unsafeUnwrap(),
    ).toEqual({ arm: "refused", code: "REGISTER_UNREADABLE", message: "the register is unreadable" });
  });

  it("refuses a Claude arm picked for any reason but SEAT_REFUSED or UNROUTED, and one with no history", () => {
    expect([
      messengerOpenOf({
        out: JSON.stringify({ ...claude, selectedBecause: { code: "REGISTER_UNREADABLE", message: "m" } }),
      })._unsafeUnwrapErr().message,
      messengerOpenOf({ out: JSON.stringify({ ...claude, history: undefined }) })._unsafeUnwrapErr().message,
      messengerOpenOf({ out: JSON.stringify({ arm: "gemini", ok: true }) })._unsafeUnwrapErr().message,
    ]).toEqual([
      "talk messenger printed JSON that carries no selectedBecause of SEAT_REFUSED or UNROUTED",
      "talk messenger printed JSON that carries no well-formed history",
      "talk messenger printed JSON that carries no arm",
    ]);
  });
});
