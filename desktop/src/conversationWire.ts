/**
 * What a Messenger conversation carries over the app session harness's wire: the events one app-hosted Claude card's
 * conversation streams, the bounded read a caller gets of them, and the limits both sides hold. One of the protocol's
 * mirrored siblings: the same bytes in the desktop and in the CLI, held equal by the mirror test, so it names nothing
 * either tree alone holds.
 *
 * A conversation is the owner's typed turns into ONE visible card the app hosts for the orb Messenger, and the agent's
 * top-level prose answering each. Nothing else rides it: no tool's name, input, output or title, no subagent's prose,
 * no launch instruction, no message a verb sent the card outside a conversation turn. The card on screen is where the
 * model runs (rule 2); this wire only lets the Messenger page type into it and read it back.
 */
import { hasOptionalStrings, hasStrings, isObject } from "./wireBasics.js";

/**
 * Why an app-hosted session exists beyond being a seat: `messenger` is the orb Messenger's typed Claude card, the only
 * session whose conversation the wire serves. A launch names it; every other launch names none.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export type AppSessionPurpose = "messenger";

/** Every {@link AppSessionPurpose}, which a guard checks a launch's purpose against. */
export const APP_SESSION_PURPOSES: readonly AppSessionPurpose[] = ["messenger"];

/**
 * The longest owner turn a conversation takes, in UTF-16 code units: the Messenger box's own bound. At the worst JSON
 * escape (six bytes a unit) one turn is 96,000 bytes, well inside a protocol line.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export const CONVERSATION_TEXT_MAX_CHARS = 16_000;

/**
 * The longest piece of agent prose one event carries, in UTF-16 code units: longer prose is split across events, so
 * no one event is past 12,000 bytes at the worst escape.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export const CONVERSATION_DELTA_MAX_CHARS = 2_000;

/**
 * The longest stop reason, failure or close reason an event carries, in UTF-16 code units; longer is cut.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export const CONVERSATION_NOTE_MAX_CHARS = 2_000;

/**
 * The longest caller key for one turn, in UTF-16 code units.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export const CONVERSATION_CLIENT_TURN_ID_MAX_CHARS = 200;

/**
 * The longest a read waits for an event past its cursor, in milliseconds: one connection is held at most this long,
 * and a caller that wants to keep following reads again.
 */
export const CONVERSATION_WAIT_MAX_MS = 25_000;

/**
 * The most events one read answers. The app's own byte bound on what it keeps (`desktop/src/conversationLog.ts`) is
 * what keeps a whole answer inside a protocol line; a caller reads again from `nextAfter` for the rest.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export const CONVERSATION_BATCH_MAX_EVENTS = 128;

/**
 * What became of an owner turn the app accepted: sent to the agent now, held behind the running turn, or a repeat of
 * a turn already accepted under the same caller key, answered with that turn's id and never sent twice.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export type ConversationTurnDisposition = "started" | "queued" | "already-accepted";

/**
 * Every {@link ConversationTurnDisposition}, which a guard checks an answer against.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export const CONVERSATION_TURN_DISPOSITIONS: ReadonlySet<string> = new Set(["started", "queued", "already-accepted"]);

/**
 * What a stop did: asked the running turn to stop, or found it already over, which is an answer and not a refusal.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export type ConversationStopDisposition = "requested" | "already-ended";

/**
 * Every {@link ConversationStopDisposition}, which a guard checks an answer against.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export const CONVERSATION_STOP_DISPOSITIONS: ReadonlySet<string> = new Set(["requested", "already-ended"]);

/**
 * Whether a value is a caller's key for one turn: not empty, and within {@link CONVERSATION_CLIENT_TURN_ID_MAX_CHARS}.
 *
 * @param value anything parsed off the wire
 * @returns true for a usable key
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export function isClientTurnId(value: unknown): value is string {
  return typeof value === "string" && value !== "" && value.length <= CONVERSATION_CLIENT_TURN_ID_MAX_CHARS;
}

/**
 * Whether a value is an owner turn's text: not empty, and within {@link CONVERSATION_TEXT_MAX_CHARS}.
 *
 * @param value anything parsed off the wire
 * @returns true for text a turn may carry
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export function isConversationText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value.length <= CONVERSATION_TEXT_MAX_CHARS;
}

/**
 * Whether a value is a read's wait: a whole number of milliseconds from 0 to {@link CONVERSATION_WAIT_MAX_MS}.
 *
 * @param value anything parsed off the wire
 * @returns true for a wait the app holds a connection for
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export function isConversationWait(value: unknown): value is number {
  return typeof value === "number" && isCount({ floor: 0, value }) && value <= CONVERSATION_WAIT_MAX_MS;
}

/**
 * Whether a value is a read's cursor: the last `seq` a caller has, 0 before any.
 *
 * @param value anything parsed off the wire
 * @returns true for a cursor
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export function isConversationCursor(value: unknown): value is number {
  return isCount({ floor: 0, value });
}

/**
 * One event of a conversation, numbered by `seq` from 1 with no gap, in the order the app saw it.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export type ConversationEvent =
  /** The owner's turn reached the agent: sent to it, not merely accepted, so a queued turn is told apart. */
  | {
      readonly kind: "turn-started";
      readonly seq: number;
      readonly atIso: string;
      readonly turnId: string;
      readonly clientTurnId: string;
      readonly text: string;
    }
  /** A piece of the agent's top-level prose for that turn, in order; a turn's pieces joined are its answer. */
  | {
      readonly kind: "agent-text-delta";
      readonly seq: number;
      readonly atIso: string;
      readonly turnId: string;
      readonly text: string;
    }
  /** The turn is over: `end_turn` when it answered, `interrupted` when it was stopped, otherwise the vendor's reason. */
  | {
      readonly kind: "turn-ended";
      readonly seq: number;
      readonly atIso: string;
      readonly turnId: string;
      readonly stopReason: string;
    }
  /** The session failed, during a turn when `turnId` names one. */
  | {
      readonly kind: "failure";
      readonly seq: number;
      readonly atIso: string;
      readonly turnId?: string;
      readonly message: string;
    }
  /** The conversation is over: the card was stopped or closed, or its session went. Always the last event. */
  | { readonly kind: "closed"; readonly seq: number; readonly atIso: string; readonly reason: string };

/**
 * Events past a cursor that the app no longer holds: it keeps a bounded window and drops the oldest whole events. A
 * reader shows the loss; it never reads the window as the whole conversation.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export interface ConversationCut {
  /** The first event still held. */
  readonly beforeSeq: number;
  /** How many events past the cursor were dropped before it. */
  readonly droppedEvents: number;
}

/**
 * One read of a conversation: the events past the cursor the app still holds, in order, at most
 * {@link CONVERSATION_BATCH_MAX_EVENTS}; the cursor to read from next; and what was dropped past the cursor asked for.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export interface ConversationRead {
  readonly events: readonly ConversationEvent[];
  readonly nextAfter: number;
  readonly cut: ConversationCut | null;
}

/**
 * The four requests a Messenger card takes over the app protocol, each naming the card by `sessionId`.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export type ConversationRequest =
  /**
   * The owner's typed turn, answered `conversation.turn-accepted`. `clientTurnId` is the caller's key: a repeat under
   * the same key and text is answered with the turn already accepted, never sent twice; the same key with other text
   * is refused `CLIENT_TURN_CONFLICT`. Refused `CONVERSATION_UNSUPPORTED` for a session not launched for the Messenger.
   */
  | {
      readonly kind: "conversation.turn.start";
      readonly sessionId: string;
      readonly clientTurnId: string;
      readonly text: string;
    }
  /**
   * The events past `after`, answered `conversation.events`: at once when one is held, else once one arrives or
   * `waitMs` passes, whichever is first.
   */
  | {
      readonly kind: "conversation.events.read";
      readonly sessionId: string;
      readonly after: number;
      readonly waitMs: number;
    }
  /** The conversation from its oldest held event, answered `conversation.events` without waiting. */
  | { readonly kind: "conversation.history.read"; readonly sessionId: string }
  /**
   * Stop the running turn `turnId` names, leaving the card open, answered `conversation.turn-stopped`. Refused
   * `TURN_NOT_CURRENT` for a turn the conversation never accepted, or one still queued behind another.
   */
  | { readonly kind: "conversation.turn.stop"; readonly sessionId: string; readonly turnId: string };

/**
 * What the app answers a {@link ConversationRequest} it carried out.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export type ConversationResponse =
  /** The turn a `conversation.turn.start` named, under the id its events carry. */
  | {
      readonly kind: "conversation.turn-accepted";
      readonly turnId: string;
      readonly clientTurnId: string;
      readonly disposition: ConversationTurnDisposition;
    }
  /** One read of the conversation. */
  | ({ readonly kind: "conversation.events" } & ConversationRead)
  /** What a `conversation.turn.stop` did to the turn it named. */
  | {
      readonly kind: "conversation.turn-stopped";
      readonly turnId: string;
      readonly disposition: ConversationStopDisposition;
    };

/**
 * Why the app refused a {@link ConversationRequest}, beside the refusals every request shares.
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export type ConversationRefusalCode =
  /** The request named a session not launched for the Messenger. */
  | "CONVERSATION_UNSUPPORTED"
  /** A turn's caller key was already used for other text. */
  | "CLIENT_TURN_CONFLICT"
  /** A stop named a turn that is not the one running. */
  | "TURN_NOT_CURRENT"
  /** A conversation holds as many caller keys as it remembers, so it takes no more turns. */
  | "CONVERSATION_FULL";

/** Whether a value is a whole number at least `floor`. */
function isCount({ value, floor }: { value: unknown; floor: number }): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= floor;
}

/** Whether a value is a string no longer than `max` code units. */
function isBounded({ value, max }: { value: unknown; max: number }): boolean {
  return typeof value === "string" && value.length <= max;
}

/**
 * Whether a value is one conversation event, each kind carrying exactly its own fields within their bounds.
 *
 * @param value anything parsed off the wire
 * @returns true for a well-formed event
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export function isConversationEvent(value: unknown): value is ConversationEvent {
  if (!isObject(value) || !isCount({ floor: 1, value: value["seq"] }) || !hasStrings({ keys: ["atIso"], value })) {
    return false;
  }
  switch (value["kind"]) {
    case "turn-started": {
      return (
        hasStrings({ keys: ["turnId", "clientTurnId"], value }) &&
        isBounded({ max: CONVERSATION_TEXT_MAX_CHARS, value: value["text"] })
      );
    }
    case "agent-text-delta": {
      return (
        hasStrings({ keys: ["turnId"], value }) &&
        isBounded({ max: CONVERSATION_DELTA_MAX_CHARS, value: value["text"] })
      );
    }
    case "turn-ended": {
      return (
        hasStrings({ keys: ["turnId"], value }) &&
        isBounded({ max: CONVERSATION_NOTE_MAX_CHARS, value: value["stopReason"] })
      );
    }
    case "failure": {
      return (
        hasOptionalStrings({ keys: ["turnId"], value }) &&
        isBounded({ max: CONVERSATION_NOTE_MAX_CHARS, value: value["message"] })
      );
    }
    case "closed": {
      return isBounded({ max: CONVERSATION_NOTE_MAX_CHARS, value: value["reason"] });
    }
    default: {
      return false;
    }
  }
}

/**
 * Whether a value is one read of a conversation, its events in strictly rising order and its cursor at or past the
 * last of them.
 *
 * @param value anything parsed off the wire
 * @returns true for a well-formed read
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export function isConversationRead(value: unknown): value is ConversationRead {
  if (!isObject(value)) {
    return false;
  }
  const { events, cut, nextAfter } = value;
  if (typeof nextAfter !== "number" || !isCount({ floor: 0, value: nextAfter })) {
    return false;
  }
  if (!Array.isArray(events) || events.length > CONVERSATION_BATCH_MAX_EVENTS) {
    return false;
  }
  if (!events.every((event) => isConversationEvent(event))) {
    return false;
  }
  let previous = 0;
  for (const event of events as readonly ConversationEvent[]) {
    if (event.seq <= previous) {
      return false;
    }
    previous = event.seq;
  }
  if (previous > nextAfter) {
    return false;
  }
  return (
    cut === null ||
    (isObject(cut) &&
      isCount({ floor: 1, value: cut["beforeSeq"] }) &&
      isCount({ floor: 1, value: cut["droppedEvents"] }))
  );
}

/**
 * Whether a request object is one of the four conversation requests, every field within its bound. The protocol's
 * request guard hands this every kind it does not know itself.
 *
 * @param value a parsed request object
 * @returns true for a well-formed conversation request, false for any other kind
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export function isConversationRequest({ value }: { value: Readonly<Record<string, unknown>> }): boolean {
  if (!hasStrings({ keys: ["sessionId"], value })) {
    return false;
  }
  switch (value["kind"]) {
    case "conversation.turn.start": {
      return isClientTurnId(value["clientTurnId"]) && isConversationText(value["text"]);
    }
    case "conversation.events.read": {
      return isConversationCursor(value["after"]) && isConversationWait(value["waitMs"]);
    }
    case "conversation.history.read": {
      return true;
    }
    case "conversation.turn.stop": {
      return hasStrings({ keys: ["turnId"], value }) && value["turnId"] !== "";
    }
    default: {
      return false;
    }
  }
}

/**
 * Whether a response object is one of the three conversation answers. The protocol's response guard hands this every
 * kind it does not know itself.
 *
 * @param value a parsed response object
 * @returns true for a well-formed conversation answer, false for any other kind
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export function isConversationResponse({ value }: { value: Readonly<Record<string, unknown>> }): boolean {
  const disposition = value["disposition"];
  switch (value["kind"]) {
    case "conversation.turn-accepted": {
      return (
        hasStrings({ keys: ["turnId"], value }) &&
        isClientTurnId(value["clientTurnId"]) &&
        typeof disposition === "string" &&
        CONVERSATION_TURN_DISPOSITIONS.has(disposition)
      );
    }
    case "conversation.events": {
      return isConversationRead(value);
    }
    case "conversation.turn-stopped": {
      return (
        hasStrings({ keys: ["turnId"], value }) &&
        typeof disposition === "string" &&
        CONVERSATION_STOP_DISPOSITIONS.has(disposition)
      );
    }
    default: {
      return false;
    }
  }
}

/**
 * Cut a note to {@link CONVERSATION_NOTE_MAX_CHARS}, never splitting a surrogate pair, ending in `…` when cut.
 *
 * @param text the stop reason, failure or close reason
 * @returns the text whole when it fits, else its head and `…`
 * @internal to the CLI's copy: the desktop's copy of this mirrored file is its consumer
 */
export function boundedConversationNote({ text }: { text: string }): string {
  if (text.length <= CONVERSATION_NOTE_MAX_CHARS) {
    return text;
  }
  const head = text.slice(0, CONVERSATION_NOTE_MAX_CHARS - 1);
  const last = head.charCodeAt(head.length - 1);
  const whole = last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
  return `${whole}…`;
}
