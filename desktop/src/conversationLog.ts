/**
 * A Messenger card's conversation, as the control plane keeps it: a bounded window of events, the caller keys it has
 * accepted, and the turn the agent is answering. Pure: no clock, no process, no socket. The registry reducer's
 * Messenger half (`sessionRegistryConversation.ts`) moves it and `sessionControl.ts` reads it; what crosses the wire
 * is `conversationWire.ts`.
 *
 * What it keeps is no wider than a snapshot already keeps: the owner's own typed text and the agent's top-level prose.
 * A tool's name, input, output or title never enters it, nor a subagent's prose, nor any prompt that was not a
 * conversation turn — the card's launch instruction and a verb's `cmux send` included — because only a turn the
 * conversation started is attributed, and prose arriving with no such turn running is dropped.
 */
import { createHash } from "node:crypto";

import {
  boundedConversationNote,
  CONVERSATION_BATCH_MAX_EVENTS,
  CONVERSATION_DELTA_MAX_CHARS,
  type ConversationEvent,
  type ConversationRead,
} from "./conversationWire";

/** The most events a conversation holds; the oldest whole event goes first, and a read past it says so. */
export const CONVERSATION_LOG_MAX_EVENTS = 256;

/**
 * The most bytes of serialised events a conversation holds: half a protocol line, so a read of every held event
 * (`APP_HARNESS_MAX_LINE_BYTES`, 1 MiB) always fits one line with its envelope.
 */
export const CONVERSATION_LOG_MAX_BYTES = 524_288;

/** The most caller keys a conversation remembers: past it, a new turn is refused rather than a key forgotten. */
export const CONVERSATION_MAX_TURNS = 1_024;

/** What separates two of the agent's text blocks in one turn's streamed prose. */
const BLOCK_SEPARATOR = "\n\n";

/** One turn the conversation accepted, by the caller's key and a digest of its text, never the text itself. */
interface AcceptedTurn {
  readonly clientTurnId: string;
  readonly textDigest: string;
  readonly turnId: string;
}

/** The turn the agent is answering now. */
interface ActiveTurn {
  readonly turnId: string;
  /** A text block of this turn ended, so the next prose opens a new block. */
  readonly blockEnded: boolean;
  /** Prose streamed since the last block ended, so the block's final text adds nothing. */
  readonly streamed: boolean;
}

/** A conversation's whole state. */
export interface ConversationLog {
  /** The events still held, oldest first, `seq` rising by one. */
  readonly events: readonly ConversationEvent[];
  /** The serialised bytes of {@link ConversationLog.events}. */
  readonly heldBytes: number;
  /** The `seq` the next event takes. */
  readonly nextSeq: number;
  readonly accepted: readonly AcceptedTurn[];
  readonly active: ActiveTurn | undefined;
  /** A `closed` event was appended: nothing follows it. */
  readonly closed: boolean;
}

/** A conversation before anything happened in it. */
export const EMPTY_CONVERSATION: ConversationLog = {
  accepted: [],
  active: undefined,
  closed: false,
  events: [],
  heldBytes: 0,
  nextSeq: 1,
};

/** An event as a caller hands it over: everything but the `seq` the log assigns. */
type UnnumberedEvent = ConversationEvent extends infer Event
  ? Event extends ConversationEvent
    ? Omit<Event, "seq">
    : never
  : never;

/**
 * The digest a caller key's text is remembered by, so a repeat is told from a conflict without holding the text. It
 * hashes the string's UTF-16 code units, never its UTF-8: UTF-8 turns every lone surrogate into U+FFFD, so two
 * different texts would share a digest and a conflict would answer as a repeat.
 *
 * @param text the owner's turn
 * @returns the text's SHA-256, hex
 */
export function conversationTextDigest({ text }: { text: string }): string {
  return createHash("sha256").update(text, "utf16le").digest("hex");
}

function sizeOf({ event }: { event: ConversationEvent }): number {
  return Buffer.byteLength(JSON.stringify(event), "utf8");
}

/** Append events in order, then drop the oldest whole events until both bounds hold. */
function appended({ log, added }: { log: ConversationLog; added: readonly UnnumberedEvent[] }): ConversationLog {
  if (log.closed) {
    return log;
  }
  let nextSeq = log.nextSeq;
  const numbered = added.map((event): ConversationEvent => {
    const seq = nextSeq;
    nextSeq += 1;
    return { ...event, seq };
  });
  const events = [...log.events, ...numbered];
  let heldBytes = numbered.reduce((sum, event) => sum + sizeOf({ event }), log.heldBytes);
  let start = 0;
  while (
    start < events.length - 1 &&
    (events.length - start > CONVERSATION_LOG_MAX_EVENTS || heldBytes > CONVERSATION_LOG_MAX_BYTES)
  ) {
    heldBytes -= sizeOf({ event: events[start]! });
    start += 1;
  }
  return { ...log, events: events.slice(start), heldBytes, nextSeq };
}

/** Split prose into pieces of at most {@link CONVERSATION_DELTA_MAX_CHARS}, never splitting a surrogate pair. */
function pieces({ text }: { text: string }): readonly string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > CONVERSATION_DELTA_MAX_CHARS) {
    const last = rest.charCodeAt(CONVERSATION_DELTA_MAX_CHARS - 1);
    const cut = last >= 0xd800 && last <= 0xdbff ? CONVERSATION_DELTA_MAX_CHARS - 1 : CONVERSATION_DELTA_MAX_CHARS;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest !== "") {
    out.push(rest);
  }
  return out;
}

/** What a new turn's caller key and text come to against the turns already accepted. */
export type TurnAcceptance =
  | { readonly kind: "new"; readonly conversation: ConversationLog }
  | { readonly kind: "repeat"; readonly turnId: string }
  | { readonly kind: "conflict" }
  | { readonly kind: "full" };

/**
 * Accept an owner turn under its caller key: a new key is remembered under `turnId`; the same key with the same text
 * is the turn already accepted; the same key with other text is a conflict; a conversation already holding
 * {@link CONVERSATION_MAX_TURNS} keys takes no new one.
 *
 * @param conversation the conversation before the turn
 * @param clientTurnId the caller's key
 * @param textDigest the turn's text, by {@link conversationTextDigest}
 * @param turnId the id a new turn takes
 * @returns which of the four it was, with the conversation remembering a new key
 */
export function acceptConversationTurn({
  conversation,
  clientTurnId,
  textDigest,
  turnId,
}: {
  conversation: ConversationLog;
  clientTurnId: string;
  textDigest: string;
  turnId: string;
}): TurnAcceptance {
  const known = conversation.accepted.find((turn) => turn.clientTurnId === clientTurnId);
  if (known !== undefined) {
    return known.textDigest === textDigest ? { kind: "repeat", turnId: known.turnId } : { kind: "conflict" };
  }
  if (conversation.accepted.length >= CONVERSATION_MAX_TURNS) {
    return { kind: "full" };
  }
  return {
    conversation: { ...conversation, accepted: [...conversation.accepted, { clientTurnId, textDigest, turnId }] },
    kind: "new",
  };
}

/**
 * Whether the conversation accepted a turn under this id.
 *
 * @param turnId the id a caller named
 * @returns true for a turn it accepted, running, queued or over
 */
export function conversationKnowsTurn({
  conversation,
  turnId,
}: {
  conversation: ConversationLog;
  turnId: string;
}): boolean {
  return conversation.accepted.some((turn) => turn.turnId === turnId);
}

/** End the running turn, when one runs, with `stopReason`. */
function endedActive({
  conversation,
  stopReason,
  atIso,
}: {
  conversation: ConversationLog;
  stopReason: string;
  atIso: string;
}): ConversationLog {
  const { active } = conversation;
  if (active === undefined) {
    return conversation;
  }
  const ended = appended({
    added: [
      { atIso, kind: "turn-ended", stopReason: boundedConversationNote({ text: stopReason }), turnId: active.turnId },
    ],
    log: conversation,
  });
  return { ...ended, active: undefined };
}

/**
 * A conversation turn was sent to the agent: it is the running turn from here, and its start is an event.
 *
 * @param conversation the conversation before it
 * @param clientTurnId the caller's key it was accepted under
 * @param text the owner's text, whole
 * @param atIso when it was sent
 * @returns the conversation with the turn started
 */
export function conversationOnTurnSent({
  conversation,
  turnId,
  clientTurnId,
  text,
  atIso,
}: {
  conversation: ConversationLog;
  turnId: string;
  clientTurnId: string;
  text: string;
  atIso: string;
}): ConversationLog {
  // A turn is sent only after the last one ended, so a turn still marked running here missed its end: say so.
  const settled = endedActive({ atIso, conversation, stopReason: "superseded" });
  const started = appended({ added: [{ atIso, clientTurnId, kind: "turn-started", text, turnId }], log: settled });
  return { ...started, active: { blockEnded: false, streamed: false, turnId } };
}

/**
 * Some of the agent's top-level prose streamed: appended to the running turn, opening a new block after one ended,
 * and dropped when no conversation turn runs (the launch instruction's answer, a verb's message).
 *
 * @param conversation the conversation before it
 * @param text the streamed prose
 * @param atIso when it arrived
 * @returns the conversation with the prose appended, or unchanged
 */
export function conversationOnDelta({
  conversation,
  text,
  atIso,
}: {
  conversation: ConversationLog;
  text: string;
  atIso: string;
}): ConversationLog {
  const { active } = conversation;
  if (active === undefined || text === "") {
    return conversation;
  }
  const prose = active.blockEnded ? `${BLOCK_SEPARATOR}${text}` : text;
  const { turnId } = active;
  const next = appended({
    added: pieces({ text: prose }).map((piece) => ({ atIso, kind: "agent-text-delta" as const, text: piece, turnId })),
    log: conversation,
  });
  return { ...next, active: { blockEnded: false, streamed: true, turnId } };
}

/**
 * One of the agent's text blocks finished. Its prose already streamed as deltas, so it adds nothing — unless none
 * streamed, when the whole block is appended, so a worker that sends no deltas still loses no prose.
 *
 * @param conversation the conversation before it
 * @param text the block's final text
 * @param atIso when it arrived
 * @returns the conversation with the block closed
 */
export function conversationOnAgentText({
  conversation,
  text,
  atIso,
}: {
  conversation: ConversationLog;
  text: string;
  atIso: string;
}): ConversationLog {
  const { active } = conversation;
  if (active === undefined) {
    return conversation;
  }
  const caught = active.streamed ? conversation : conversationOnDelta({ atIso, conversation, text });
  const { turnId } = active;
  return { ...caught, active: { blockEnded: true, streamed: false, turnId } };
}

/**
 * The running turn ended, with the vendor's stop reason.
 *
 * @param conversation the conversation before it
 * @param stopReason why the turn ended
 * @returns the conversation with no turn running
 */
export function conversationOnTurnEnded({
  conversation,
  stopReason,
  atIso,
}: {
  conversation: ConversationLog;
  stopReason: string;
  atIso: string;
}): ConversationLog {
  return endedActive({ atIso, conversation, stopReason });
}

/** The session's failure as an event, naming the running turn when one runs; unchanged when it did not fail. */
function withFailure({
  conversation,
  failure,
  atIso,
}: {
  conversation: ConversationLog;
  failure: string | undefined;
  atIso: string;
}): ConversationLog {
  if (failure === undefined) {
    return conversation;
  }
  const message = boundedConversationNote({ text: failure });
  const turnId = conversation.active?.turnId;
  if (turnId === undefined) {
    return appended({ added: [{ atIso, kind: "failure", message }], log: conversation });
  }
  return appended({ added: [{ atIso, kind: "failure", message, turnId }], log: conversation });
}

/**
 * The conversation is over: a running turn ends `interrupted`, a failure is said when there was one, and `closed` is
 * the last event. A second close changes nothing.
 *
 * @param conversation the conversation before it
 * @param reason why it closed
 * @param failure the session's failure, when it failed
 * @returns the closed conversation
 */
export function conversationOnClosed({
  conversation,
  reason,
  failure,
  atIso,
}: {
  conversation: ConversationLog;
  reason: string;
  failure: string | undefined;
  atIso: string;
}): ConversationLog {
  if (conversation.closed) {
    return conversation;
  }
  const ended = endedActive({
    atIso,
    conversation: withFailure({ atIso, conversation, failure }),
    stopReason: "interrupted",
  });
  const closing = appended({
    added: [{ atIso, kind: "closed", reason: boundedConversationNote({ text: reason }) }],
    log: ended,
  });
  return { ...closing, closed: true };
}

/**
 * The events past a cursor, at most {@link CONVERSATION_BATCH_MAX_EVENTS}, and what was dropped past it. A cursor
 * past the newest event is from a log this app no longer holds — a resumed session's conversation starts again at
 * 1 — so the read starts over from the oldest event held. A cursor at a closed log's newest event is answered with
 * that `closed` event once more: a closed read answers at once, so an empty one would send a follow straight back
 * to ask again, forever, and the `closed` event is what ends it.
 *
 * @param after the last `seq` the caller has, 0 before any
 * @returns the read
 */
export function readConversation({
  conversation,
  after,
}: {
  conversation: ConversationLog;
  after: number;
}): ConversationRead {
  const newest = conversation.nextSeq - 1;
  const from = after > newest ? 0 : after;
  const closing = conversation.events.at(-1);
  if (conversation.closed && from === newest && closing !== undefined) {
    return { cut: null, events: [closing], nextAfter: closing.seq };
  }
  const past = conversation.events.filter((event) => event.seq > from);
  const events = past.slice(0, CONVERSATION_BATCH_MAX_EVENTS);
  const oldest = conversation.events[0];
  const dropped = oldest === undefined ? 0 : oldest.seq - (from + 1);
  const cut = dropped > 0 && oldest !== undefined ? { beforeSeq: oldest.seq, droppedEvents: dropped } : null;
  const last = events.at(-1);
  return { cut, events, nextAfter: last === undefined ? from : last.seq };
}

/**
 * Whether a read from this cursor would answer at once rather than wait: an event is held past it, or the
 * conversation is closed and nothing more will come.
 *
 * @param after the caller's cursor
 * @returns true when a read should not wait
 */
export function conversationHasNews({
  conversation,
  after,
}: {
  conversation: ConversationLog;
  after: number;
}): boolean {
  return conversation.closed || readConversation({ after, conversation }).events.length > 0;
}
