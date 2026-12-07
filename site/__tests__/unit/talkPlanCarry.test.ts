/**
 * A running Codex turn's carry (`site/lib/talkPlanCarry.ts`): every text part of every input message read in order,
 * and anything a second run could repeat spoiling it for good. The notification shapes are the app-server's own, as
 * the owner's talk thread journals record them.
 */
import { describe, expect, it } from "vitest";

import { carriedTurnOf, foldTurnCarry, TurnCarries, type TurnCarry } from "../../lib/talkPlanCarry";

/** One `item/*` notification's params on the call's own thread. */
const params = ({ turnId, item, threadId = "thread-1" }: { turnId: string; item: unknown; threadId?: string }) => ({
  item,
  threadId,
  turnId,
});

/** A completed input message of `parts`. */
const input = ({ id, parts }: { id: string; parts: readonly unknown[] }) => ({
  clientId: null,
  content: parts,
  id,
  type: "userMessage",
});

const DELEGATION = "<realtime_delegation>\n  <input>Read the briefing on my screen</input>\n</realtime_delegation>";
const RECORD = 'SLOPWEAVER_SPOKEN_RECORD begins below.\n[{"text":"Hey","who":"owner"}]';

/**
 * Fold every notification in order.
 *
 * @returns the carries after the last
 */
const folded = ({
  notifications,
}: {
  notifications: readonly { method: string; params: unknown }[];
}): ReadonlyMap<string, TurnCarry> =>
  notifications.reduce<ReadonlyMap<string, TurnCarry>>(
    (carries, { method, params: p }) => foldTurnCarry({ carries, method, params: p, threadId: "thread-1" }),
    new Map(),
  );

describe("a turn's carry", () => {
  // Measured: a delegated turn carries the delegation, then each spoken record steered into it, as its own message.
  it("reads every text part of every input message in order, past reasoning and a compaction", () => {
    const carries = folded({
      notifications: [
        {
          method: "item/completed",
          params: params({ item: input({ id: "u-1", parts: [{ text: DELEGATION, type: "text" }] }), turnId: "t-1" }),
        },
        { method: "item/started", params: params({ item: { id: "r-1", type: "reasoning" }, turnId: "t-1" }) },
        { method: "item/started", params: params({ item: { id: "c-1", type: "contextCompaction" }, turnId: "t-1" }) },
        {
          method: "item/completed",
          params: params({ item: input({ id: "u-2", parts: [{ text: RECORD, type: "text" }] }), turnId: "t-1" }),
        },
        // A replayed completion of the first message is the same message.
        {
          method: "item/completed",
          params: params({ item: input({ id: "u-1", parts: [{ text: DELEGATION, type: "text" }] }), turnId: "t-1" }),
        },
      ],
    });
    const carried = carriedTurnOf({ carries, running: new Set(["t-1"]), turnId: "t-1" });
    expect(carried._unsafeUnwrap()).toEqual({ texts: [DELEGATION, RECORD], turnId: "t-1" });
  });

  it("spoils the turn for good once it begins a tool call, even after more input arrives", () => {
    const carries = folded({
      notifications: [
        {
          method: "item/completed",
          params: params({ item: input({ id: "u-1", parts: [{ text: DELEGATION, type: "text" }] }), turnId: "t-1" }),
        },
        {
          method: "item/started",
          params: params({ item: { id: "d-1", tool: "read_screen", type: "dynamicToolCall" }, turnId: "t-1" }),
        },
        {
          method: "item/completed",
          params: params({ item: input({ id: "u-2", parts: [{ text: RECORD, type: "text" }] }), turnId: "t-1" }),
        },
      ],
    });
    const refused = carriedTurnOf({ carries, running: new Set(["t-1"]), turnId: "t-1" })._unsafeUnwrapErr();
    expect([refused.code, refused.message]).toEqual([
      "SPOILED",
      "turn t-1 cannot run again: it began an item of type dynamicToolCall, which may not run twice",
    ]);
  });

  it("spoils it on a message the voice may already have spoken, and on an input part that is not text", () => {
    const spoken = folded({
      notifications: [
        {
          method: "item/completed",
          params: params({ item: input({ id: "u-1", parts: [{ text: DELEGATION, type: "text" }] }), turnId: "t-1" }),
        },
        { method: "item/started", params: params({ item: { id: "a-1", type: "agentMessage" }, turnId: "t-1" }) },
      ],
    });
    const framed = folded({
      notifications: [
        {
          method: "item/completed",
          params: params({
            item: input({
              id: "u-1",
              parts: [
                { text: DELEGATION, type: "text" },
                { path: "/f.png", type: "localImage" },
              ],
            }),
            turnId: "t-1",
          }),
        },
      ],
    });
    expect([
      carriedTurnOf({ carries: spoken, running: new Set(["t-1"]), turnId: "t-1" })._unsafeUnwrapErr().message,
      carriedTurnOf({ carries: framed, running: new Set(["t-1"]), turnId: "t-1" })._unsafeUnwrapErr().message,
    ]).toEqual([
      "turn t-1 cannot run again: it began an item of type agentMessage, which may not run twice",
      "turn t-1 cannot run again: an input part that is not text (localImage)",
    ]);
  });

  it("refuses a turn that is not the call's only one running, and one whose input was never read", () => {
    const carries = folded({
      notifications: [
        {
          method: "item/completed",
          params: params({ item: input({ id: "u-1", parts: [{ text: DELEGATION, type: "text" }] }), turnId: "t-1" }),
        },
      ],
    });
    expect([
      carriedTurnOf({ carries, running: new Set(["t-1", "t-2"]), turnId: "t-1" })._unsafeUnwrapErr().code,
      carriedTurnOf({ carries, running: new Set(), turnId: "t-1" })._unsafeUnwrapErr().code,
      carriedTurnOf({ carries, running: new Set(["t-3"]), turnId: "t-3" })._unsafeUnwrapErr().code,
    ]).toEqual(["NOT_SOLE", "NOT_SOLE", "UNREAD"]);
  });

  it("ignores another thread's items and a message whose shape it has not met spoils the turn", () => {
    const carries = folded({
      notifications: [
        {
          method: "item/completed",
          params: params({
            item: input({ id: "u-9", parts: [{ text: "elsewhere", type: "text" }] }),
            threadId: "thread-2",
            turnId: "t-1",
          }),
        },
        { method: "item/completed", params: params({ item: { id: "u-1", type: "userMessage" }, turnId: "t-2" }) },
      ],
    });
    expect([
      carriedTurnOf({ carries, running: new Set(["t-1"]), turnId: "t-1" })._unsafeUnwrapErr().code,
      carriedTurnOf({ carries, running: new Set(["t-2"]), turnId: "t-2" })._unsafeUnwrapErr().message,
    ]).toEqual(["UNREAD", "turn t-2 cannot run again: an input message the console cannot read"]);
  });

  it("remembers a carried turn, and forgets an ended one's input", () => {
    const carries = new TurnCarries();
    const delegation = params({
      item: input({ id: "u-1", parts: [{ text: DELEGATION, type: "text" }] }),
      turnId: "t-1",
    });
    carries.item({ method: "item/completed", params: delegation, threadId: "thread-1" });
    expect(carries.wasCarried({ turnId: "t-1" })).toBe(false);
    expect(carries.claim({ running: new Set(["t-1"]), turnId: "t-1" }).isOk()).toBe(true);
    expect(carries.wasCarried({ turnId: "t-1" })).toBe(true);
    carries.item({ method: "item/completed", params: { ...delegation, turnId: "t-2" }, threadId: "thread-1" });
    carries.ended({ turnId: "t-2" });
    expect(carries.claim({ running: new Set(["t-2"]), turnId: "t-2" })._unsafeUnwrapErr().code).toBe("UNREAD");
  });
});
