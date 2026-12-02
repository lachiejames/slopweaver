/**
 * The request guards over the call registry: a typed conversation held with NO plan call behind it — the Claude arm,
 * whose tools run in its own visible card — is refused 409 by every route serving the page's tools, claims and
 * answers, while the event stream and the typed send still reach it. Driven through the real registry with a plain
 * conversation object standing in for the card's adapter.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { MeetingLedger } from "../../lib/meetingLedger";
import { forgetPlanCall, heldContextFor, holdTypedConversation, planCallById } from "../../lib/talkCallRegistry";
import {
  NO_PAGE_TOOLS,
  readCallRequest,
  readConversationRequest,
  refuseAnchorWithoutPageTools,
} from "../../lib/talkCallRequest";
import { TalkNoticeLedger } from "../../lib/talkNoticeLedger";
import type { TypedConversation } from "../../lib/typedConversation";

/** The site's root, where the routes are read from. */
const SITE_ROOT = join(import.meta.dirname, "..", "..");

/** The id the stand-in conversation is held under. */
const CARD_ID = "card-conversation-1";

/** What a same-origin press from the console served on port 3000 carries. */
const PRESS = {
  "content-type": "application/json",
  host: "localhost:3000",
  origin: "http://localhost:3000",
  "sec-fetch-site": "same-origin",
};

/**
 * A console press with an empty JSON object body.
 *
 * @returns the POST
 */
function press(): Request {
  return new Request(`http://localhost:3000/api/talk/call/${CARD_ID}/claim`, {
    body: "{}",
    headers: PRESS,
    method: "POST",
  });
}

/**
 * A typed conversation that does nothing, standing in for the Claude card's adapter.
 *
 * @returns the conversation
 */
function cardConversation(): TypedConversation {
  return {
    activityMs: 0,
    id: CARD_ID,
    madeMs: 0,
    replying: false,
    say: async () => ({ kind: "refused", reason: "not under test" }),
    stop: () => undefined,
    subscribe: () => ({ replay: [], unsubscribe: () => undefined }),
    surface: "typed",
  };
}

/** Hold the stand-in as the Claude arm holds its card: typed, with no plan call. */
function holdCardConversation(): void {
  holdTypedConversation({
    call: cardConversation(),
    context: heldContextFor({
      instance: "owner",
      ownerMeetings: new MeetingLedger(),
      ownerNotices: new TalkNoticeLedger(),
    }),
    end: async () => undefined,
    killNow: () => undefined,
    planCall: undefined,
  });
}

afterEach(() => {
  forgetPlanCall({ id: CARD_ID });
});

describe("a typed conversation with no plan call behind it", () => {
  it("is refused 409 by the plan-call guard, naming that its tools run in its own card", async () => {
    holdCardConversation();
    const read = await readCallRequest({ id: CARD_ID, maxBytes: 1024, request: press() });
    expect(read).toEqual({ refused: NO_PAGE_TOOLS, status: 409 });
    expect(planCallById({ id: CARD_ID })).toBe(undefined);
  });

  it("is reached by the conversation guard the event stream and the typed send take", async () => {
    holdCardConversation();
    const read = await readConversationRequest({ id: CARD_ID, maxBytes: 1024, request: press() });
    expect("conversation" in read).toBe(true);
    const { conversation } = read as Extract<typeof read, { conversation: unknown }>;
    expect(conversation.kind).toBe("typed");
    expect(conversation.call.id).toBe(CARD_ID);
  });

  it("is refused 409 as a draft edit's anchor, while an anchor naming no held conversation passes as before", () => {
    holdCardConversation();
    expect(refuseAnchorWithoutPageTools({ anchor: `talk-call:${CARD_ID}#t1` })).toEqual({
      refused: NO_PAGE_TOOLS,
      status: 409,
    });
    expect(refuseAnchorWithoutPageTools({ anchor: "talk-call:no-such-call#t1" })).toBe(undefined);
  });

  it("is checked by the draft route before it builds the verb's argv", () => {
    const route = readFileSync(join(SITE_ROOT, "app", "api", "talk", "draft", "route.ts"), "utf8");
    const guarded = route.indexOf("refuseAnchorWithoutPageTools({ anchor: wire.anchor })");
    expect(guarded).toBeGreaterThan(0);
    expect(guarded).toBeLessThan(route.indexOf("talkDraftArgv({ wire })"));
  });

  it("is 404 once forgotten, by both guards", async () => {
    holdCardConversation();
    forgetPlanCall({ id: CARD_ID });
    const gone = `no plan call is live under ${CARD_ID}; it ended, or this server restarted`;
    expect(await readCallRequest({ id: CARD_ID, maxBytes: 1024, request: press() })).toEqual({
      refused: gone,
      status: 404,
    });
    expect(await readConversationRequest({ id: CARD_ID, maxBytes: 1024, request: press() })).toEqual({
      refused: gone,
      status: 404,
    });
  });
});
