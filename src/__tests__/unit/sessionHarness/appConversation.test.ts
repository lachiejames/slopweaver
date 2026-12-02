/**
 * The CLI's half of a Messenger conversation over a scripted app: each request goes out as the protocol names it and
 * its one expected answer comes back typed, an app built before conversations is told apart from one that refused,
 * a follow emits every event and every declared loss in order until the conversation closes, and only the owner's
 * own terminal may open a turn.
 */
import { describe, expect, it } from "vitest";

import { err, ok, unwrap, unwrapErr } from "../../../lib/result.js";
import {
  AppConversationErrors,
  appSessionIdOf,
  type ConversationFollowItem,
  conversationCallerRefusal,
  followAppConversation,
  readAppConversationHistory,
  startAppConversationTurn,
  stopAppConversationTurn,
} from "../../../sessionHarness/appConversation.js";
import type { AppHarnessRequest, AppHarnessResponse } from "../../../sessionHarness/appProtocol.js";
import type { AppTransport, AppTransportFailure } from "../../../sessionHarness/appSocketTransport.js";

const AT = "2026-12-02T13:00:00.000Z";

type Answer = ReturnType<AppTransport> extends Promise<infer R> ? R : never;

/** A plain scripted app: answers in order, and records each request and its timeout. */
function scriptedApp({ answers }: { answers: readonly Answer[] }): {
  transport: AppTransport;
  asked: { request: AppHarnessRequest; timeoutMs: number }[];
} {
  const asked: { request: AppHarnessRequest; timeoutMs: number }[] = [];
  const transport: AppTransport = async ({ request, timeoutMs }) => {
    asked.push({ request, timeoutMs });
    return answers[asked.length - 1]!;
  };
  return { asked, transport };
}

const answered = ({ response }: { response: AppHarnessResponse }): Answer => ok(response);
const failed = ({ failure }: { failure: AppTransportFailure }): Answer => err(failure);

describe("appSessionIdOf", () => {
  it("strips the app's handle prefix and leaves a bare id alone", () => {
    expect([appSessionIdOf({ handle: "app:0b5e" }), appSessionIdOf({ handle: "0b5e" })]).toEqual(["0b5e", "0b5e"]);
  });
});

describe("conversationCallerRefusal", () => {
  it("lets the owner's terminal through and refuses any session or unproven claim", () => {
    const missing = { kind: "missing" } as const;
    const refusals = [
      conversationCallerRefusal({ caller: { kind: "none" }, detection: missing }),
      conversationCallerRefusal({ caller: { host: "app", id: "0b5e", kind: "session" }, detection: missing }),
      conversationCallerRefusal({ caller: { kind: "unproven", why: "the claim did not verify" }, detection: missing }),
    ];
    expect(refusals.map((refusal) => refusal?.code)).toEqual([undefined, "CALLER_NOT_OWNER", "CALLER_NOT_OWNER"]);
    expect(refusals[1]!.message).toContain("inside app session 0b5e");
  });

  it("refuses a Claude Code or Codex session outside cmux and the app, which the message arrows read as none", () => {
    const refusals = [
      conversationCallerRefusal({
        caller: { kind: "none" },
        detection: { kind: "active", session: { host: "claude-code", id: "a0000107" } },
      }),
      conversationCallerRefusal({
        caller: { kind: "none" },
        detection: {
          kind: "ambiguous",
          sessions: [
            { host: "claude-code", id: "a0000107" },
            { host: "codex", id: "c0000107" },
          ],
        },
      }),
    ];
    expect(refusals.map((refusal) => refusal?.code)).toEqual(["CALLER_NOT_OWNER", "CALLER_NOT_OWNER"]);
    expect(refusals.map((refusal) => refusal!.message)).toEqual([
      expect.stringContaining("inside claude-code session a0000107, so report"),
      expect.stringContaining("inside claude-code session a0000107 and codex session c0000107, so report"),
    ]);
  });
});

describe("startAppConversationTurn", () => {
  it("sends the turn as the protocol names it and reads back its id and disposition", async () => {
    const app = scriptedApp({
      answers: [
        answered({
          response: { clientTurnId: "k1", disposition: "started", kind: "conversation.turn-accepted", turnId: "t1" },
        }),
      ],
    });
    const result = await startAppConversationTurn({
      clientTurnId: "k1",
      sessionId: "0b5e",
      text: "what broke?",
      transport: app.transport,
    });
    expect(unwrap(result)).toEqual({ disposition: "started", turnId: "t1" });
    expect(app.asked).toEqual([
      {
        request: { clientTurnId: "k1", kind: "conversation.turn.start", sessionId: "0b5e", text: "what broke?" },
        timeoutMs: 30_000,
      },
    ]);
  });

  it("names an app built before conversations apart from a refusal, an unreachable app and a wrong answer", async () => {
    const answers: readonly Answer[] = [
      failed({ failure: { code: "BAD_REQUEST", kind: "refused", message: "unknown kind" } }),
      failed({ failure: { code: "CONVERSATION_UNSUPPORTED", kind: "refused", message: "not a Messenger card" } }),
      failed({ failure: { causeCode: "ENOENT", kind: "unreachable", message: "no socket" } }),
      answered({ response: { disposition: "already-ended", kind: "conversation.turn-stopped", turnId: "t1" } }),
    ];
    const app = scriptedApp({ answers });
    const start = async (): Promise<string> =>
      unwrapErr(
        await startAppConversationTurn({ clientTurnId: "k1", sessionId: "0b5e", text: "hi", transport: app.transport }),
      ).code;
    const codes = [await start(), await start(), await start(), await start()];
    expect(codes).toEqual(["APP_PREDATES_CONVERSATION", "APP_REFUSED", "APP_UNREACHABLE", "UNEXPECTED_ANSWER"]);
  });
});

describe("stopAppConversationTurn and readAppConversationHistory", () => {
  it("asks each as the protocol names it and reads back the one answer it expects", async () => {
    const app = scriptedApp({
      answers: [
        answered({ response: { disposition: "requested", kind: "conversation.turn-stopped", turnId: "t1" } }),
        answered({
          response: { cut: { beforeSeq: 9, droppedEvents: 8 }, events: [], kind: "conversation.events", nextAfter: 8 },
        }),
      ],
    });
    const stopped = await stopAppConversationTurn({ sessionId: "0b5e", transport: app.transport, turnId: "t1" });
    const history = await readAppConversationHistory({ sessionId: "0b5e", transport: app.transport });
    expect([unwrap(stopped), unwrap(history)]).toEqual([
      "requested",
      { cut: { beforeSeq: 9, droppedEvents: 8 }, events: [], nextAfter: 8 },
    ]);
    expect(app.asked.map((ask) => ask.request)).toEqual([
      { kind: "conversation.turn.stop", sessionId: "0b5e", turnId: "t1" },
      { kind: "conversation.history.read", sessionId: "0b5e" },
    ]);
  });
});

describe("followAppConversation", () => {
  it("emits each declared loss and every event in order, advancing the cursor, until the conversation closes", async () => {
    const app = scriptedApp({
      answers: [
        answered({
          response: {
            cut: { beforeSeq: 4, droppedEvents: 2 },
            events: [{ atIso: AT, kind: "agent-text-delta", seq: 4, text: "Hel", turnId: "t1" }],
            kind: "conversation.events",
            nextAfter: 4,
          },
        }),
        answered({ response: { cut: null, events: [], kind: "conversation.events", nextAfter: 4 } }),
        answered({
          response: {
            cut: null,
            events: [
              { atIso: AT, kind: "turn-ended", seq: 5, stopReason: "end_turn", turnId: "t1" },
              { atIso: AT, kind: "closed", reason: "stopped", seq: 6 },
            ],
            kind: "conversation.events",
            nextAfter: 6,
          },
        }),
      ],
    });
    const items: ConversationFollowItem[] = [];
    const result = await followAppConversation({
      after: 1,
      emit: (item) => {
        items.push(item);
      },
      sessionId: "0b5e",
      transport: app.transport,
      waitMs: 10,
    });
    expect(unwrap(result)).toBe(6);
    expect(items.map((item) => (item.kind === "cut" ? `cut:${item.droppedEvents}` : item.event.kind))).toEqual([
      "cut:2",
      "agent-text-delta",
      "turn-ended",
      "closed",
    ]);
    expect(app.asked.map((ask) => [ask.request, ask.timeoutMs])).toEqual([
      [{ after: 1, kind: "conversation.events.read", sessionId: "0b5e", waitMs: 10 }, 5_010],
      [{ after: 4, kind: "conversation.events.read", sessionId: "0b5e", waitMs: 10 }, 5_010],
      [{ after: 4, kind: "conversation.events.read", sessionId: "0b5e", waitMs: 10 }, 5_010],
    ]);
  });

  it("stops on the first failed read with its typed error", async () => {
    const failure: AppTransportFailure = { code: "SESSION_NOT_FOUND", kind: "refused", message: "no such session" };
    const app = scriptedApp({ answers: [failed({ failure })] });
    const result = await followAppConversation({
      after: 0,
      emit: () => undefined,
      sessionId: "0b5e",
      transport: app.transport,
      waitMs: 10,
    });
    expect(unwrapErr(result)).toEqual(
      AppConversationErrors.fromTransport({ failure, kind: "conversation.events.read" }),
    );
    expect(unwrapErr(result).code).toBe("APP_REFUSED");
  });
});
