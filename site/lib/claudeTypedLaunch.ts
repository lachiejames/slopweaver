/**
 * The EFFECTFUL half of the Claude arm's typed open: hold a {@link ClaudeTypedConversation} on the card `talk messenger`
 * picked, with the real verbs and this server's clock, in the registry beside every other conversation. Its own file
 * so the adapter stays pure of the registry and the route stays a route.
 *
 * The registry's `end` — what the page's Stop awaits — stops the card's running turn first; its `stop` — a newer typed
 * open, the server's exit — only lets the card go. Its `killNow` kills the follow, the one child it holds.
 */
import { randomUUID } from "node:crypto";

import { claudeConversationPort } from "./claudeConversationPort";
import type { ClaudeConversationRead, ClaudeMessengerSession } from "./claudeConversationWire";
import { ClaudeTypedConversation } from "./claudeTypedConversation";
import { processMeetingLedger } from "./meetingLedger";
import type { ConversationInstance } from "./talkArbiter";
import { forgetPlanCall, heldContextFor, holdTypedConversation } from "./talkCallRegistry";
import { processTalkNoticeLedger } from "./talkNoticeLedger";

/**
 * Hold the card for this page and start reading it.
 *
 * @param session the card `talk messenger` seated or reused
 * @param history its held history, read as the card's past
 * @param instance whose page it is — always the owner's, since a test open never reaches the Claude arm
 * @returns the console's id for it, or why it ended before it could be held
 */
export function openClaudeTypedConversation({
  session,
  history,
  instance,
}: {
  session: ClaudeMessengerSession;
  history: ClaudeConversationRead;
  instance: ConversationInstance;
}): { readonly callId: string } | { readonly notOpened: string } {
  const conversation = new ClaudeTypedConversation({
    clock: {
      after: ({ ms, run }) => {
        const timer = setTimeout(run, ms);
        return () => {
          clearTimeout(timer);
        };
      },
      nowMs: () => Date.now(),
    },
    handle: session.handle,
    history,
    id: randomUUID(),
    onEnded: ({ id }) => {
      forgetPlanCall({ id });
    },
    port: claudeConversationPort(),
  });
  // Its history already held the card's close, or its follow could not start: nothing to hold.
  const endedBecause = conversation.endedBecause;
  if (endedBecause !== undefined) {
    return { notOpened: `the Claude card could not be followed: ${endedBecause}` };
  }
  holdTypedConversation({
    call: conversation,
    context: heldContextFor({
      instance,
      ownerMeetings: processMeetingLedger(),
      ownerNotices: processTalkNoticeLedger(),
    }),
    end: (input) => conversation.end(input),
    killNow: () => {
      conversation.killNow();
    },
    planCall: undefined,
  });
  return { callId: conversation.id };
}
