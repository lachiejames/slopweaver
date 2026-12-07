/**
 * `PlanCall` carrying its one running Codex turn across a context rollover (`site/lib/talkPlanCarry.ts`): the claim, the
 * interrupt it sends, the old call never handing that turn's answer to its voice, and the successor starting exactly the
 * same input on its own thread. Measured: a call held its rollover on "work is in flight" while Codex compacted
 * the thread mid-turn, and the owner heard 91 s of nothing.
 */
import { describe, expect, it } from "vitest";

import {
  eventsOf,
  failure,
  itemLine,
  listening,
  NUDGES,
  result,
  type Script,
  settle,
  spokenAfter,
  turnLine,
} from "./harness";

const DELEGATION = "<realtime_delegation>\n  <input>Read the briefing on my screen</input>\n</realtime_delegation>";
const RECORD = 'SLOPWEAVER_SPOKEN_RECORD begins below.\n[{"text":"Read the briefing","who":"owner"}]';

const STEER = 'SLOPWEAVER_SPOKEN_RECORD begins below.\n[{"text":"Just the first item","who":"owner"}]';

/** The carried turn's final answer completing. */
const ANSWER = { id: "a-1", phase: "final_answer", text: "The briefing has three items.", type: "agentMessage" };

/** A child that also takes a `turn/start`, as the successor's carried start writes one. */
const STARTS = { ...NUDGES, "turn/start": result({ turn: { id: "t-9" } }) };

/**
 * A turn `t-1` that has been handed the delegation and a spoken record, and is thinking and compacting.
 *
 * @param script how the child answers, when a test needs its interrupt to fail
 * @returns the harness, listening
 */
async function compactingTurn({ script = STARTS }: { script?: Script } = {}): Promise<
  Awaited<ReturnType<typeof listening>>
> {
  const h = await listening({ script });
  h.call.receive({ chunk: turnLine({ method: "turn/started", status: "inProgress", turnId: "t-1" }) });
  for (const [id, text] of [
    ["u-1", DELEGATION],
    ["u-2", RECORD],
  ] as const) {
    const item = { clientId: null, content: [{ text, type: "text" }], id, type: "userMessage" };
    h.call.receive({ chunk: itemLine({ item, method: "item/completed", turnId: "t-1" }) });
  }
  h.call.receive({
    chunk: itemLine({ item: { id: "r-1", type: "reasoning" }, method: "item/started", turnId: "t-1" }),
  });
  h.call.receive({
    chunk: itemLine({ item: { id: "c-1", type: "contextCompaction" }, method: "item/started", turnId: "t-1" }),
  });
  return h;
}

describe("carrying a running turn to the successor", () => {
  it("carries the turn's exact input, interrupts it, and never hands its answer to this call's voice", async () => {
    const h = await compactingTurn();
    expect(h.call.carryTurn({ turnId: "t-1" })._unsafeUnwrap()).toEqual({ texts: [DELEGATION, RECORD], turnId: "t-1" });
    const before = h.written.length;
    expect((await h.call.interruptCarried({ turnId: "t-1" })).isOk()).toBe(true);
    expect(h.written.slice(before).map((line) => [line["method"], line["params"]])).toEqual([
      ["turn/interrupt", { threadId: "thread-1", turnId: "t-1" }],
    ]);
    h.call.receive({ chunk: itemLine({ item: ANSWER, method: "item/completed", turnId: "t-1" }) });
    h.call.receive({ chunk: turnLine({ method: "turn/completed", status: "interrupted", turnId: "t-1" }) });
    h.clock.advance({ ms: 30_000 });
    await settle();
    expect(spokenAfter({ before, h })).toEqual([]);
    expect(eventsOf({ seen: h.seen }).filter((event) => event.kind === "held-answer")).toEqual([]);
  });

  // A turn still running past an unconfirmed interrupt could act here, then again on the successor.
  it("gives the carry up when the interrupt is not confirmed, and hands the turn's answer back to this voice", async () => {
    const h = await compactingTurn({ script: { ...STARTS, "turn/interrupt": failure("no such turn") } });
    h.call.carryTurn({ turnId: "t-1" })._unsafeUnwrap();
    const given = (await h.call.interruptCarried({ turnId: "t-1" }))._unsafeUnwrapErr();
    const before = h.written.length;
    h.call.receive({ chunk: itemLine({ item: ANSWER, method: "item/completed", turnId: "t-1" }) });
    h.call.receive({ chunk: turnLine({ method: "turn/completed", status: "completed", turnId: "t-1" }) });
    h.clock.advance({ ms: 30_000 });
    await settle();
    expect([given.code, spokenAfter({ before, h })]).toEqual(["NOT_STOPPED", [ANSWER.text]]);
  });

  // Steered while the interrupt was on its way: the successor would otherwise run the turn without that message.
  it("carries a message steered into the turn after its claim, and keeps the carry across more thinking", async () => {
    const h = await compactingTurn();
    h.call.carryTurn({ turnId: "t-1" })._unsafeUnwrap();
    const steer = { clientId: null, content: [{ text: STEER, type: "text" }], id: "u-3", type: "userMessage" };
    h.call.receive({ chunk: itemLine({ item: steer, method: "item/completed", turnId: "t-1" }) });
    h.call.receive({
      chunk: itemLine({ item: { id: "r-2", type: "reasoning" }, method: "item/started", turnId: "t-1" }),
    });
    expect((await h.call.interruptCarried({ turnId: "t-1" }))._unsafeUnwrap()).toEqual({
      texts: [DELEGATION, RECORD, STEER],
      turnId: "t-1",
    });
  });

  it("gives the carry up when the turn began a tool after its claim, even with the interrupt confirmed", async () => {
    const h = await compactingTurn();
    h.call.carryTurn({ turnId: "t-1" })._unsafeUnwrap();
    const tool = { id: "d-1", tool: "read_screen", type: "dynamicToolCall" };
    h.call.receive({ chunk: itemLine({ item: tool, method: "item/started", turnId: "t-1" }) });
    const given = (await h.call.interruptCarried({ turnId: "t-1" }))._unsafeUnwrapErr();
    expect([given.code, given.message]).toEqual([
      "SPOILED",
      "turn t-1 cannot run again: it began an item of type dynamicToolCall, which may not run twice",
    ]);
  });

  it("starts the carried input on its own thread, byte for byte, one text part each", async () => {
    const h = await listening({ script: STARTS });
    const before = h.written.length;
    await h.call.startCarried({ texts: [DELEGATION, RECORD] });
    expect(h.written.slice(before).map((line) => [line["method"], line["params"]])).toEqual([
      [
        "turn/start",
        {
          input: [
            { text: DELEGATION, type: "text" },
            { text: RECORD, type: "text" },
          ],
          threadId: "thread-1",
        },
      ],
    ]);
    expect(eventsOf({ seen: h.seen }).filter((event) => event.kind === "error")).toEqual([]);
  });

  it("says a carried start that failed as the call's error, so the silence the voice keeps has a reason", async () => {
    const h = await listening({ script: { ...NUDGES, "turn/start": failure("thread busy") } });
    await h.call.startCarried({ texts: [DELEGATION] });
    expect(eventsOf({ seen: h.seen }).filter((event) => event.kind === "error")).toEqual([
      {
        kind: "error",
        message: "the request carried from the call before this one did not start: thread busy",
      },
    ]);
  });

  it("refuses a turn that began a tool, and sends no interrupt for it", async () => {
    const h = await compactingTurn();
    const tool = { id: "d-1", tool: "read_screen", type: "dynamicToolCall" };
    h.call.receive({ chunk: itemLine({ item: tool, method: "item/started", turnId: "t-1" }) });
    const refused = h.call.carryTurn({ turnId: "t-1" })._unsafeUnwrapErr();
    const before = h.written.length;
    await h.call.interruptCarried({ turnId: "t-1" });
    expect([refused.code, h.written.length - before]).toEqual(["SPOILED", 0]);
  });

  it("refuses once the call has ended", async () => {
    const h = await compactingTurn();
    h.call.stop({ reason: "the owner hung up" });
    expect(h.call.carryTurn({ turnId: "t-1" })._unsafeUnwrapErr()).toEqual({
      code: "CALL_GONE",
      message: "the call has ended",
    });
  });
});
