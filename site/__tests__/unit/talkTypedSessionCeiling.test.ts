/*
 * The typed twin at its 90-minute ceiling, over a fake child and a fake clock: an answer being written when the ceiling
 * comes is let land before the close, a send past it is refused, and what is left is bounded ten minutes on. Without
 * this, a message sent seconds before the ceiling had its turn killed and its answer never written, which the owner read
 * as Codex broken.
 *
 * The child is a plain fake port that answers requests from a script; nothing is mocked.
 */
import { describe, expect, it } from "vitest";

import {
  LIFETIME_REASON,
  PLAN_CALL_LIMITS,
  type PlanCallEvent,
  type SequencedEvent,
  TYPED_CEILING_ANSWER_GRACE_REASON,
} from "../../lib/planCallContract";
import { TYPED_UNSURE_HOLD_MS } from "../../lib/talkArbiter";
import { STILL_REPLYING } from "../../lib/talkTypedSession";
import { completed, line, opened, PLAN_LOGIN, result, started } from "./talkTypedSessionHarness";

/**
 * The thread's whole answer to turn t-1, as `item/completed` carries it.
 *
 * @param text the answer
 * @returns the notification line
 */
function answer({ text }: { text: string }): string {
  return line({
    method: "item/completed",
    params: { item: { id: "msg-1", text, type: "agentMessage" }, threadId: "thread-1", turnId: "t-1" },
  });
}

/**
 * What the owner sees end a conversation: every whole message written, and the close.
 *
 * @returns those events, in order
 */
function endOf({ seen }: { seen: readonly SequencedEvent[] }): PlanCallEvent[] {
  return seen
    .map(({ event }) => event)
    .filter((event) => event.kind === "closed" || (event.kind === "written" && event.final));
}

describe("TypedPlanSession at its ceiling", () => {
  it("lets the answer to a message sent just before the ceiling land, then closes", async () => {
    const h = await opened();
    h.clock.advance({ ms: PLAN_CALL_LIMITS.lifetimeMs - 9_000 });
    expect((await h.session.say({ messageId: "m-1", text: "hi" })).kind).toBe("accepted");
    h.session.receive({ chunk: started({ turnId: "t-1" }) });
    h.clock.advance({ ms: 9_000 });
    expect(h.kills.count).toBe(0);
    expect((await h.session.say({ messageId: "m-2", text: "and?" })).kind).toBe("refused");
    h.session.receive({ chunk: answer({ text: "Here it is." }) });
    expect(h.kills.count).toBe(0);
    h.session.receive({ chunk: completed({ turnId: "t-1" }) });
    expect(endOf({ seen: h.seen })).toEqual([
      { final: true, itemId: "msg-1", kind: "written", text: "Here it is.", turnId: "t-1" },
      { kind: "closed", reason: LIFETIME_REASON },
    ]);
    expect(h.kills.count).toBe(1);
    expect(h.written.filter((m) => m["method"] === "turn/start").length).toBe(1);
  });

  it("waits for an answer the thread writes after saying its turn completed", async () => {
    const h = await opened();
    expect((await h.session.say({ messageId: "m-1", text: "hi" })).kind).toBe("accepted");
    h.session.receive({ chunk: started({ turnId: "t-1" }) });
    h.clock.advance({ ms: PLAN_CALL_LIMITS.lifetimeMs });
    h.session.receive({ chunk: completed({ turnId: "t-1" }) });
    expect(h.kills.count).toBe(0);
    h.session.receive({ chunk: answer({ text: "Late but whole." }) });
    expect(endOf({ seen: h.seen })).toEqual([
      { final: true, itemId: "msg-1", kind: "written", text: "Late but whole.", turnId: "t-1" },
      { kind: "closed", reason: LIFETIME_REASON },
    ]);
  });

  it("closes at once when the turn still running at the ceiling fails, writing no answer", async () => {
    const h = await opened();
    expect((await h.session.say({ messageId: "m-1", text: "hi" })).kind).toBe("accepted");
    h.session.receive({ chunk: started({ turnId: "t-1" }) });
    h.clock.advance({ ms: PLAN_CALL_LIMITS.lifetimeMs });
    h.session.receive({
      chunk: line({
        method: "turn/completed",
        params: {
          threadId: "thread-1",
          turn: { error: { message: "stream dropped" }, id: "t-1", items: [], status: "failed" },
        },
      }),
    });
    expect(endOf({ seen: h.seen })).toEqual([{ kind: "closed", reason: LIFETIME_REASON }]);
    expect(h.kills.count).toBe(1);
  });

  it("is bounded: an answer still unwritten ten minutes past the ceiling closes with the reason the page shows", async () => {
    const h = await opened();
    expect((await h.session.say({ messageId: "m-1", text: "hi" })).kind).toBe("accepted");
    h.session.receive({ chunk: started({ turnId: "t-1" }) });
    // Two steps: the fake clock jumps to where it is told, so a timer armed on the way counts from there.
    h.clock.advance({ ms: PLAN_CALL_LIMITS.lifetimeMs });
    h.clock.advance({ ms: PLAN_CALL_LIMITS.typedCeilingAnswerGraceMs - 1 });
    expect(h.kills.count).toBe(0);
    h.clock.advance({ ms: 1 });
    expect(endOf({ seen: h.seen })).toEqual([{ kind: "closed", reason: TYPED_CEILING_ANSWER_GRACE_REASON }]);
    expect(h.kills.count).toBe(1);
  });

  it("holds a send of unknown fate past the ceiling only until its hold runs out", async () => {
    const h = await opened({ script: { ...PLAN_LOGIN, "turn/start": result({}) } });
    h.clock.advance({ ms: PLAN_CALL_LIMITS.lifetimeMs - 5_000 });
    expect((await h.session.say({ messageId: "m-1", text: "hi" })).kind).toBe("ambiguous");
    h.clock.advance({ ms: 5_000 });
    expect(h.kills.count).toBe(0);
    expect(await h.session.say({ messageId: "m-2", text: "again" })).toEqual({
      kind: "refused",
      reason: STILL_REPLYING,
    });
    h.clock.advance({ ms: TYPED_UNSURE_HOLD_MS - 5_000 - 1 });
    expect(h.kills.count).toBe(0);
    h.clock.advance({ ms: 1 });
    expect(endOf({ seen: h.seen })).toEqual([{ kind: "closed", reason: LIFETIME_REASON }]);
    expect(h.kills.count).toBe(1);
  });
});
