/**
 * The session registry's Messenger half: the two conversation requests a card takes, and what a conversation hears of
 * the session it lives in. Only a Claude card launched for the Messenger holds a conversation (`conversationLog.ts`);
 * every other session refuses a request and hears nothing here. A turn is delivered through `sessionRegistryTurn.ts`,
 * exactly as a typed-in message is.
 */
import {
  acceptConversationTurn,
  type ConversationLog,
  conversationKnowsTurn,
  conversationOnAgentText,
  conversationOnClosed,
  conversationOnDelta,
  conversationOnTurnEnded,
  conversationTextDigest,
} from "./conversationLog";
import {
  type PendingPrompt,
  type RegistryEntry,
  type RegistryEvent,
  type RegistryStep,
  type SessionRegistry,
  withConversation,
  withEntry,
} from "./sessionRegistryShape";
import { ENDED, submitted } from "./sessionRegistryTurn";
import type { FromWorker } from "./sessionWorker/workerWire";

/**
 * The conversation closed with the session, saying why, and the session's failure when it failed.
 *
 * @param reason why the session ended, as the closed event says it
 * @param failure the session's own failure, `undefined` unless it failed
 * @param atIso when it ended
 * @returns the entry with its conversation closed
 */
export function closedConversation({
  entry,
  reason,
  failure,
  atIso,
}: {
  entry: RegistryEntry;
  reason: string;
  failure: string | undefined;
  atIso: string;
}): RegistryEntry {
  return withConversation({
    change: (conversation) => conversationOnClosed({ atIso, conversation, failure, reason }),
    entry,
  });
}

/**
 * What a worker's report adds to the conversation, before the reducer acts on it: streamed and whole prose to the
 * running turn, a running turn's end, and the close of a session that failed or closed. Streamed prose reaches only
 * the conversation; the card's echo waits for the block's `agent-text`. A conversation's turn ends before the next
 * prompt is sent, so its `turn-ended` precedes the next `turn-started`.
 *
 * @param report the worker's report
 * @param atIso when it arrived
 * @returns the entry with the report heard, or the same entry when it holds no conversation or the report adds nothing
 */
export function conversationHeard({
  entry,
  report,
  atIso,
}: {
  entry: RegistryEntry;
  report: FromWorker;
  atIso: string;
}): RegistryEntry {
  switch (report.kind) {
    case "agent-text": {
      const { text } = report;
      return withConversation({
        change: (conversation) => conversationOnAgentText({ atIso, conversation, text }),
        entry,
      });
    }
    case "agent-text-delta": {
      const { text } = report;
      return withConversation({ change: (conversation) => conversationOnDelta({ atIso, conversation, text }), entry });
    }
    case "turn-ended": {
      const { stopReason } = report;
      return entry.snapshot.state === "running"
        ? withConversation({
            change: (conversation) => conversationOnTurnEnded({ atIso, conversation, stopReason }),
            entry,
          })
        : entry;
    }
    case "failed": {
      return closedConversation({ atIso, entry, failure: report.message, reason: "the session failed" });
    }
    case "closed": {
      return closedConversation({ atIso, entry, failure: undefined, reason: "the session closed" });
    }
    // Readiness, usage and tool activity carry nothing a conversation keeps.
    case "ready":
    case "model-resolved":
    case "turn-usage":
    case "context-occupancy":
    case "tool-activity": {
      return entry;
    }
    default: {
      const never: never = report;
      return never;
    }
  }
}

/** The live session a conversation request names, or the refusal of one that is gone or holds no conversation. */
function conversationEntry({
  registry,
  sessionId,
}: {
  registry: SessionRegistry;
  sessionId: string;
}):
  | { readonly entry: RegistryEntry; readonly conversation: ConversationLog }
  | { readonly refusal: NonNullable<RegistryStep["refusal"]> } {
  const entry = registry.get(sessionId);
  if (entry === undefined || ENDED.has(entry.snapshot.state)) {
    return { refusal: { code: "SESSION_NOT_FOUND", message: `no live app session ${sessionId}` } };
  }
  if (entry.conversation === undefined) {
    return {
      refusal: {
        code: "CONVERSATION_UNSUPPORTED",
        message: `app session ${sessionId} was not launched for the Messenger, so it holds no conversation`,
      },
    };
  }
  return { conversation: entry.conversation, entry };
}

/** The refusal of a caller key already used for other text. */
function conflictRefusal({
  clientTurnId,
  sessionId,
}: {
  clientTurnId: string;
  sessionId: string;
}): NonNullable<RegistryStep["refusal"]> {
  return {
    code: "CLIENT_TURN_CONFLICT",
    message: `turn key ${clientTurnId} was already used for other text in app session ${sessionId}`,
  };
}

/**
 * A turn into a session that has ended but still holds its conversation: a key it remembers is answered as it would
 * be live, so a caller whose answer was lost learns its turn was taken, and any other key is refused with nothing
 * recorded. `undefined` for a session that is live, gone, or holds no conversation.
 */
function endedTurnAnswer({
  registry,
  event,
}: {
  registry: SessionRegistry;
  event: Extract<RegistryEvent, { kind: "conversation-turn" }>;
}): RegistryStep | undefined {
  const { sessionId, clientTurnId, text, turnId } = event;
  const entry = registry.get(sessionId);
  if (entry?.conversation === undefined || !ENDED.has(entry.snapshot.state)) {
    return undefined;
  }
  const textDigest = conversationTextDigest({ text });
  const acceptance = acceptConversationTurn({ clientTurnId, conversation: entry.conversation, textDigest, turnId });
  if (acceptance.kind === "repeat") {
    return { accepted: { disposition: "already-accepted", turnId: acceptance.turnId }, registry, sends: [] };
  }
  if (acceptance.kind === "conflict") {
    return { refusal: conflictRefusal({ clientTurnId, sessionId }), registry, sends: [] };
  }
  return {
    refusal: { code: "SESSION_NOT_FOUND", message: `no live app session ${sessionId}` },
    registry,
    sends: [],
  };
}

/** A new turn the conversation accepted: sent now to an idle session, otherwise held as a `later` message is. */
function deliveredTurn({
  registry,
  event,
  entry,
}: {
  registry: SessionRegistry;
  event: Extract<RegistryEvent, { kind: "conversation-turn" }>;
  entry: RegistryEntry;
}): RegistryStep {
  const { sessionId, turnId, clientTurnId, text, atIso } = event;
  const prompt: PendingPrompt = { text, turn: { clientTurnId, turnId } };
  if (entry.snapshot.state === "idle") {
    return {
      accepted: { disposition: "started", turnId },
      registry: withEntry({ change: () => submitted({ atIso, entry, prompt }), registry, sessionId }),
      sends: [{ instruction: { kind: "prompt", text }, sessionId }],
    };
  }
  return {
    accepted: { disposition: "queued", turnId },
    registry: withEntry({ change: () => ({ ...entry, pending: [...entry.pending, prompt] }), registry, sessionId }),
    sends: [],
  };
}

/**
 * An owner turn into a Messenger card. Its caller key is checked first, even after the card has ended, so a repeat is
 * answered with the turn already accepted and sent nothing; a new turn goes now to an idle session and otherwise waits
 * as a `later` message does, and an ended card refuses it.
 *
 * @param event the turn, its id minted by the control plane
 * @returns the registry after it, the prompt to send, and the turn's disposition or the refusal
 */
export function onConversationTurn({
  registry,
  event,
}: {
  registry: SessionRegistry;
  event: Extract<RegistryEvent, { kind: "conversation-turn" }>;
}): RegistryStep {
  const { sessionId, turnId, clientTurnId, text } = event;
  const ended = endedTurnAnswer({ event, registry });
  if (ended !== undefined) {
    return ended;
  }
  const found = conversationEntry({ registry, sessionId });
  if ("refusal" in found) {
    return { refusal: found.refusal, registry, sends: [] };
  }
  const acceptance = acceptConversationTurn({
    clientTurnId,
    conversation: found.conversation,
    textDigest: conversationTextDigest({ text }),
    turnId,
  });
  switch (acceptance.kind) {
    case "repeat": {
      return { accepted: { disposition: "already-accepted", turnId: acceptance.turnId }, registry, sends: [] };
    }
    case "conflict": {
      return { refusal: conflictRefusal({ clientTurnId, sessionId }), registry, sends: [] };
    }
    case "full": {
      return {
        refusal: {
          code: "CONVERSATION_FULL",
          message: `app session ${sessionId} has taken as many turns as one conversation remembers; open a new Messenger card`,
        },
        registry,
        sends: [],
      };
    }
    case "new": {
      return deliveredTurn({ entry: { ...found.entry, conversation: acceptance.conversation }, event, registry });
    }
    default: {
      const never: never = acceptance;
      return never;
    }
  }
}

/**
 * Stop a Messenger turn: the running one is cancelled and its end arrives as the worker reports it; one already over
 * is answered as such; one still queued, or never accepted, is refused.
 *
 * @param event the session and the turn to stop
 * @returns the registry, the cancel to send, and what the stop did or the refusal
 */
export function onConversationStop({
  registry,
  event,
}: {
  registry: SessionRegistry;
  event: Extract<RegistryEvent, { kind: "conversation-stop" }>;
}): RegistryStep {
  const { sessionId, turnId } = event;
  const found = conversationEntry({ registry, sessionId });
  if ("refusal" in found) {
    return { refusal: found.refusal, registry, sends: [] };
  }
  if (found.conversation.active?.turnId === turnId) {
    return { registry, sends: [{ instruction: { kind: "cancel" }, sessionId }], stopped: "requested" };
  }
  const queued = found.entry.pending.some((prompt) => prompt.turn?.turnId === turnId);
  if (queued || !conversationKnowsTurn({ conversation: found.conversation, turnId })) {
    return {
      refusal: {
        code: "TURN_NOT_CURRENT",
        message: queued
          ? `turn ${turnId} is still queued behind another in app session ${sessionId}, so it has nothing to stop`
          : `app session ${sessionId}'s conversation accepted no turn ${turnId}`,
      },
      registry,
      sends: [],
    };
  }
  return { registry, sends: [], stopped: "already-ended" };
}
