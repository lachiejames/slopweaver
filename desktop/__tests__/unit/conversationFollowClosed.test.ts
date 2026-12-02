/*
 * The CLI's follow over the app's own read of a closed conversation: a follow from the closed event's seq, or from the
 * cursor a history read taken after the close hands back, ends on that `closed` event in one read. The app answers a
 * closed read at once, so before this held, an empty answer sent the follow straight back to ask again, forever. The
 * transport stops answering past a few reads, so a follow that spins fails this test instead of hanging it.
 */
import { describe, expect, it } from "vitest";

import { err, ok, unwrap } from "../../../src/lib/result.js";
import {
  type ConversationFollowItem,
  followAppConversation,
  readAppConversationHistory,
} from "../../../src/sessionHarness/appConversation.js";
import type { AppHarnessRequest } from "../../../src/sessionHarness/appProtocol.js";
import type { AppTransport } from "../../../src/sessionHarness/appSocketTransport.js";
import {
  type ConversationLog,
  conversationOnClosed,
  conversationOnTurnEnded,
  conversationOnTurnSent,
  EMPTY_CONVERSATION,
  readConversation,
} from "../../src/conversationLog";

const AT = "2026-12-02T01:00:00.000Z";
const READ_LIMIT = 3;

/** Two turns, the second still running when the card's Stop closes it: the `closed` event is seq 5. */
const CLOSED = ((): ConversationLog => {
  let conversation = conversationOnTurnSent({
    atIso: AT,
    clientTurnId: "key-t1",
    conversation: EMPTY_CONVERSATION,
    text: "one",
    turnId: "t1",
  });
  conversation = conversationOnTurnEnded({ atIso: AT, conversation, stopReason: "end_turn" });
  conversation = conversationOnTurnSent({ atIso: AT, clientTurnId: "key-t2", conversation, text: "two", turnId: "t2" });
  return conversationOnClosed({ atIso: AT, conversation, failure: undefined, reason: "stopped" });
})();

/** The app's two conversation reads over one log, as `sessionControl.ts` answers them, refusing past the limit. */
function appOver({ conversation }: { conversation: ConversationLog }): {
  transport: AppTransport;
  asked: AppHarnessRequest[];
} {
  const asked: AppHarnessRequest[] = [];
  const transport: AppTransport = async ({ request }) => {
    asked.push(request);
    if (asked.length > READ_LIMIT) {
      return err({ code: "READ_LIMIT", kind: "refused", message: "the follow kept asking" });
    }
    if (request.kind === "conversation.history.read") {
      return ok({ kind: "conversation.events", ...readConversation({ after: 0, conversation }) });
    }
    if (request.kind === "conversation.events.read") {
      return ok({ kind: "conversation.events", ...readConversation({ after: request.after, conversation }) });
    }
    return err({ code: "UNEXPECTED", kind: "refused", message: request.kind });
  };
  return { asked, transport };
}

async function followFrom({
  after,
  transport,
}: {
  after: number;
  transport: AppTransport;
}): Promise<{ readonly result: number; readonly items: readonly string[] }> {
  const items: ConversationFollowItem[] = [];
  const followed = await followAppConversation({
    after,
    emit: (item) => {
      items.push(item);
    },
    sessionId: "0b5e",
    transport,
    waitMs: 10,
  });
  return {
    items: items.map((item) => (item.kind === "cut" ? "cut" : `${String(item.event.seq)} ${item.event.kind}`)),
    result: unwrap(followed),
  };
}

describe("a follow of a closed conversation", () => {
  it("ends in one read when it starts from the closed event's seq", async () => {
    expect(CLOSED.events.at(-1)).toEqual({ atIso: AT, kind: "closed", reason: "stopped", seq: 5 });
    const app = appOver({ conversation: CLOSED });
    expect(await followFrom({ after: 5, transport: app.transport })).toEqual({ items: ["5 closed"], result: 5 });
    expect(app.asked).toEqual([{ after: 5, kind: "conversation.events.read", sessionId: "0b5e", waitMs: 10 }]);
  });

  it("ends in one read when it starts from the cursor a history read taken after the close handed back", async () => {
    const app = appOver({ conversation: CLOSED });
    const history = unwrap(await readAppConversationHistory({ sessionId: "0b5e", transport: app.transport }));
    expect([history.nextAfter, history.events.map((event) => event.kind)]).toEqual([
      5,
      ["turn-started", "turn-ended", "turn-started", "turn-ended", "closed"],
    ]);
    expect(await followFrom({ after: history.nextAfter, transport: app.transport })).toEqual({
      items: ["5 closed"],
      result: 5,
    });
    expect(app.asked.map((request) => request.kind)).toEqual(["conversation.history.read", "conversation.events.read"]);
  });

  it("still emits every event once when it starts before the close", async () => {
    const app = appOver({ conversation: CLOSED });
    expect(await followFrom({ after: 2, transport: app.transport })).toEqual({
      items: ["3 turn-started", "4 turn-ended", "5 closed"],
      result: 5,
    });
    expect(app.asked.length).toBe(1);
  });
});
