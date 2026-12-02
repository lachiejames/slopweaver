/*
 * A Messenger card's conversation through the registry reducer: only a session launched for the Messenger holds one,
 * a turn starts in it when it is SENT rather than when it is accepted, a stop reaches only the running turn, and
 * every way the session ends closes it.
 */
import { describe, expect, it } from "vitest";

import type { ConversationEvent } from "../../src/conversationWire";
import { reduceRegistry } from "../../src/sessionRegistry";
import { EMPTY_REGISTRY, type RegistryEvent, type SessionRegistry } from "../../src/sessionRegistryShape";

const AT = "2026-12-02T01:00:00.000Z";
const ID = "m1";

function apply({ registry, events }: { registry: SessionRegistry; events: readonly RegistryEvent[] }): SessionRegistry {
  return events.reduce((held, event) => reduceRegistry({ event, registry: held }).registry, registry);
}

function prepared({ purpose }: { purpose: "messenger" | undefined }): RegistryEvent {
  return {
    atIso: AT,
    kind: "prepared",
    launchToken: "token-1",
    sessionId: ID,
    spec: {
      claudeMdExcludes: [],
      credential: { kind: "store", secureStorageDir: "/h/claude-one" },
      directory: "/work/acme",
      ledgerKey: "talk-messenger:owner",
      title: "Messenger",
      vendor: "claude",
      ...(purpose === undefined ? {} : { purpose }),
    },
  };
}

const READY: RegistryEvent = {
  atIso: AT,
  kind: "worker",
  report: { kind: "ready", sessionId: ID, vendorSessionId: "transcript-1" },
};

function worker({ report }: { report: Extract<RegistryEvent, { kind: "worker" }>["report"] }): RegistryEvent {
  return { atIso: AT, kind: "worker", report };
}

function turn({
  turnId,
  text,
}: {
  turnId: string;
  text: string;
}): Extract<RegistryEvent, { kind: "conversation-turn" }> {
  return { atIso: AT, clientTurnId: `key-${turnId}`, kind: "conversation-turn", sessionId: ID, text, turnId };
}

const TURN_ENDED = worker({ report: { kind: "turn-ended", sessionId: ID, stopReason: "end_turn" } });

/** The launch instruction delivered and answered, so the card is idle with a conversation still empty. */
const idle = apply({
  events: [
    prepared({ purpose: "messenger" }),
    READY,
    { atIso: AT, delivery: "later", kind: "message", sessionId: ID, text: "BOOTSTRAP" },
    worker({ report: { kind: "agent-text-delta", sessionId: ID, text: "ready" } }),
    worker({ report: { kind: "agent-text", sessionId: ID, text: "ready" } }),
    TURN_ENDED,
  ],
  registry: EMPTY_REGISTRY,
});

/** The card's Stop alone leaves it stopping; its process then going leaves it closed. */
const ENDINGS: readonly { readonly ended: readonly RegistryEvent[]; readonly state: string }[] = [
  { ended: [{ atIso: AT, kind: "stopping", sessionId: ID }], state: "stopping" },
  {
    ended: [
      { atIso: AT, kind: "stopping", sessionId: ID },
      { atIso: AT, failed: false, kind: "gone", sessionId: ID },
    ],
    state: "closed",
  },
];

function kinds({ registry }: { registry: SessionRegistry }): readonly string[] {
  return registry.get(ID)!.conversation!.events.map((event: ConversationEvent) => `${String(event.seq)} ${event.kind}`);
}

describe("a Messenger conversation in the registry", () => {
  it("is held only by a Claude session launched for the Messenger", () => {
    expect(apply({ events: [prepared({ purpose: undefined })], registry: EMPTY_REGISTRY }).get(ID)!.conversation).toBe(
      undefined,
    );
    expect(idle.get(ID)!.conversation!.events).toEqual([]);
    expect(idle.get(ID)!.snapshot.state).toBe("idle");
  });

  it("refuses a turn into a session that holds no conversation, and into one that is gone", () => {
    const plain = apply({ events: [prepared({ purpose: undefined }), READY], registry: EMPTY_REGISTRY });
    expect(reduceRegistry({ event: turn({ text: "hi", turnId: "t1" }), registry: plain }).refusal!.code).toBe(
      "CONVERSATION_UNSUPPORTED",
    );
    const gone = apply({ events: [{ atIso: AT, failed: false, kind: "gone", sessionId: ID }], registry: idle });
    expect(reduceRegistry({ event: turn({ text: "hi", turnId: "t1" }), registry: gone }).refusal!.code).toBe(
      "SESSION_NOT_FOUND",
    );
  });

  it("sends a turn into an idle card at once and starts it, then streams its prose and ends it", () => {
    const step = reduceRegistry({ event: turn({ text: "hi", turnId: "t1" }), registry: idle });
    expect(step.accepted).toEqual({ disposition: "started", turnId: "t1" });
    expect(step.sends).toEqual([{ instruction: { kind: "prompt", text: "hi" }, sessionId: ID }]);
    const answered = apply({
      events: [
        worker({ report: { kind: "agent-text-delta", sessionId: ID, text: "Hel" } }),
        worker({ report: { kind: "agent-text-delta", sessionId: ID, text: "lo" } }),
        worker({ report: { kind: "agent-text", sessionId: ID, text: "Hello" } }),
        TURN_ENDED,
      ],
      registry: step.registry,
    });
    expect(kinds({ registry: answered })).toEqual([
      "1 turn-started",
      "2 agent-text-delta",
      "3 agent-text-delta",
      "4 turn-ended",
    ]);
    expect(answered.get(ID)!.snapshot.lastAgentText).toBe("Hello");
    expect(answered.get(ID)!.snapshot.state).toBe("idle");
  });

  it("queues a turn behind a running one and starts it only when it is sent, after the first turn's end", () => {
    const running = reduceRegistry({ event: turn({ text: "one", turnId: "t1" }), registry: idle }).registry;
    const second = reduceRegistry({ event: turn({ text: "two", turnId: "t2" }), registry: running });
    expect(second.accepted).toEqual({ disposition: "queued", turnId: "t2" });
    expect(second.sends).toEqual([]);
    expect(kinds({ registry: second.registry })).toEqual(["1 turn-started"]);
    const released = reduceRegistry({ event: TURN_ENDED, registry: second.registry });
    expect(released.sends).toEqual([{ instruction: { kind: "prompt", text: "two" }, sessionId: ID }]);
    expect(kinds({ registry: released.registry })).toEqual(["1 turn-started", "2 turn-ended", "3 turn-started"]);
  });

  it("answers a repeated key with the turn already accepted and sends nothing, and refuses the key for other text", () => {
    const running = reduceRegistry({ event: turn({ text: "one", turnId: "t1" }), registry: idle }).registry;
    const repeat = reduceRegistry({
      event: { ...turn({ text: "one", turnId: "t9" }), clientTurnId: "key-t1" },
      registry: running,
    });
    expect([repeat.accepted, repeat.sends, repeat.registry]).toEqual([
      { disposition: "already-accepted", turnId: "t1" },
      [],
      running,
    ]);
    const conflict = reduceRegistry({
      event: { ...turn({ text: "other", turnId: "t9" }), clientTurnId: "key-t1" },
      registry: running,
    });
    expect(conflict.refusal!.code).toBe("CLIENT_TURN_CONFLICT");
  });

  it.each(ENDINGS)(
    "answers a known key into a $state card as it would live, refuses a new one, and records and sends nothing",
    ({ ended, state }) => {
      const running = reduceRegistry({ event: turn({ text: "one", turnId: "t1" }), registry: idle }).registry;
      const over = apply({ events: ended, registry: running });
      expect(over.get(ID)!.snapshot.state).toBe(state);
      const repeat = reduceRegistry({
        event: { ...turn({ text: "one", turnId: "t9" }), clientTurnId: "key-t1" },
        registry: over,
      });
      const conflict = reduceRegistry({
        event: { ...turn({ text: "other", turnId: "t9" }), clientTurnId: "key-t1" },
        registry: over,
      });
      const fresh = reduceRegistry({ event: turn({ text: "two", turnId: "t2" }), registry: over });
      expect([repeat.accepted, repeat.refusal]).toEqual([{ disposition: "already-accepted", turnId: "t1" }, undefined]);
      expect([conflict.accepted, conflict.refusal!.code]).toEqual([undefined, "CLIENT_TURN_CONFLICT"]);
      expect([fresh.accepted, fresh.refusal!.code]).toEqual([undefined, "SESSION_NOT_FOUND"]);
      expect([repeat, conflict, fresh].map((step) => [step.sends, step.registry === over])).toEqual([
        [[], true],
        [[], true],
        [[], true],
      ]);
    },
  );

  it("stops the running turn, finds an ended one already ended, and refuses a queued or unknown one", () => {
    const running = apply({
      events: [turn({ text: "one", turnId: "t1" }), turn({ text: "two", turnId: "t2" })],
      registry: idle,
    });
    const stop = ({ turnId, registry }: { turnId: string; registry: SessionRegistry }) =>
      reduceRegistry({ event: { kind: "conversation-stop", sessionId: ID, turnId }, registry });
    const current = stop({ registry: running, turnId: "t1" });
    expect([current.stopped, current.sends]).toEqual([
      "requested",
      [{ instruction: { kind: "cancel" }, sessionId: ID }],
    ]);
    expect(stop({ registry: running, turnId: "t2" }).refusal!.code).toBe("TURN_NOT_CURRENT");
    expect(stop({ registry: running, turnId: "nope" }).refusal!.code).toBe("TURN_NOT_CURRENT");
    const ended = apply({
      events: [worker({ report: { kind: "turn-ended", sessionId: ID, stopReason: "interrupted" } })],
      registry: running,
    });
    expect(stop({ registry: ended, turnId: "t1" }).stopped).toBe("already-ended");
  });

  it("closes the conversation when the card's Stop marks the session stopping, ending the running turn", () => {
    const running = reduceRegistry({ event: turn({ text: "one", turnId: "t1" }), registry: idle }).registry;
    const stopping = apply({
      events: [
        { atIso: AT, kind: "stopping", sessionId: ID },
        { atIso: AT, failed: false, kind: "gone", sessionId: ID },
      ],
      registry: running,
    });
    expect(kinds({ registry: stopping })).toEqual(["1 turn-started", "2 turn-ended", "3 closed"]);
    expect(stopping.get(ID)!.conversation!.events.at(-1)).toEqual({
      atIso: AT,
      kind: "closed",
      reason: "stopped",
      seq: 3,
    });
  });

  it("closes the conversation with the failure when the worker fails", () => {
    const failed = apply({
      events: [worker({ report: { kind: "failed", message: "the login expired", sessionId: ID } })],
      registry: idle,
    });
    expect(failed.get(ID)!.conversation!.events).toEqual([
      { atIso: AT, kind: "failure", message: "the login expired", seq: 1 },
      { atIso: AT, kind: "closed", reason: "the session failed", seq: 2 },
    ]);
  });

  it("keeps a turn a verb sends without a key out of the conversation", () => {
    const sent = apply({
      events: [
        { atIso: AT, delivery: "later", kind: "message", sessionId: ID, text: "from a verb" },
        worker({ report: { kind: "agent-text-delta", sessionId: ID, text: "private" } }),
        TURN_ENDED,
      ],
      registry: idle,
    });
    expect(sent.get(ID)!.conversation!.events).toEqual([]);
  });
});
