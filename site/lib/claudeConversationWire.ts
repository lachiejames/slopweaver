/**
 * The JSON the Claude Messenger's verbs print, read at the console's edge. The site imports nothing from `src/`, so
 * this mirrors exactly the four shapes the page's adapter reads, and nothing else of the app protocol:
 *
 * - `talk messenger --json` — which arm answers the box, and on the Claude arm the card and its held history
 *   (`src/cli/commands/talk/messengerRun.ts`);
 * - `cmux send --message-id` — `{clientTurnId, turnId, disposition}`;
 * - `cmux stop --turn-id` — `{disposition, turnId}`;
 * - `cmux follow` — one `{kind:"event",event}` or `{kind:"cut",beforeSeq,droppedEvents}` per line
 *   (`src/sessionHarness/appConversation.ts`), each event as `src/sessionHarness/conversationWire.ts` bounds it.
 *
 * Every bound below is that wire file's, restated; `claudeConversationWire.test.ts` pins them by value.
 */
import { err, ok, type Result } from "neverthrow";

import { type Bag, isBag } from "./bag";

/** The longest turn text the app takes, in characters. */
export const CLAUDE_TURN_TEXT_MAX_CHARS = 16_000;

/** The longest single answer delta the app sends, in characters. */
export const CLAUDE_DELTA_MAX_CHARS = 2_000;

/** The longest stop reason, failure message or close reason, in characters. */
export const CLAUDE_NOTE_MAX_CHARS = 2_000;

/** The most events one read carries. */
export const CLAUDE_READ_MAX_EVENTS = 128;

/** One event of a Messenger card's conversation. */
export type ClaudeConversationEvent =
  | {
      readonly kind: "turn-started";
      readonly seq: number;
      readonly atIso: string;
      readonly turnId: string;
      readonly clientTurnId: string;
      readonly text: string;
    }
  | {
      readonly kind: "agent-text-delta";
      readonly seq: number;
      readonly atIso: string;
      readonly turnId: string;
      readonly text: string;
    }
  | {
      readonly kind: "turn-ended";
      readonly seq: number;
      readonly atIso: string;
      readonly turnId: string;
      readonly stopReason: string;
    }
  | {
      readonly kind: "failure";
      readonly seq: number;
      readonly atIso: string;
      readonly turnId: string | undefined;
      readonly message: string;
    }
  | { readonly kind: "closed"; readonly seq: number; readonly atIso: string; readonly reason: string };

/** What the app's bounded window dropped before a cursor. */
export interface ClaudeConversationCut {
  readonly beforeSeq: number;
  readonly droppedEvents: number;
}

/** One read of a card's conversation: its events in rising order, the cursor past them, and any loss. */
export interface ClaudeConversationRead {
  readonly events: readonly ClaudeConversationEvent[];
  readonly nextAfter: number;
  readonly cut: ClaudeConversationCut | null;
}

/** One line `cmux follow` prints. */
export type ClaudeFollowItem =
  | { readonly kind: "event"; readonly event: ClaudeConversationEvent }
  | ({ readonly kind: "cut" } & ClaudeConversationCut);

/** Why the Claude arm answers the box: the seat decision refused, or routed nowhere. */
export interface ClaudeSelectedBecause {
  readonly code: "SEAT_REFUSED" | "UNROUTED";
  readonly message: string;
}

/** The card `talk messenger` opened or reused. */
export interface ClaudeMessengerSession {
  readonly sessionId: string;
  readonly handle: string;
  readonly reused: boolean;
}

/** What `talk messenger --json` printed. */
export type MessengerOpen =
  | { readonly arm: "chatgpt"; readonly offer: Bag }
  | {
      readonly arm: "claude";
      readonly selectedBecause: ClaudeSelectedBecause;
      readonly session: ClaudeMessengerSession;
      readonly history: ClaudeConversationRead;
    }
  | { readonly arm: "refused"; readonly code: string; readonly message: string };

/** What `cmux send --message-id` printed: the turn the card accepted. */
export interface ClaudeSendAccepted {
  readonly clientTurnId: string;
  readonly turnId: string;
  readonly disposition: "started" | "queued" | "already-accepted";
}

/** What `cmux stop --turn-id` printed. */
export interface ClaudeStopAccepted {
  readonly turnId: string;
  readonly disposition: "requested" | "already-ended";
}

/** Why a line one of these verbs printed was not read. */
export type ClaudeWireError =
  { readonly code: "NOT_JSON"; readonly message: string } | { readonly code: "WRONG_SHAPE"; readonly message: string };

/** The one place each {@link ClaudeWireError} is built. */
export const ClaudeWireErrors = {
  notJson: ({ what, text }: { what: string; text: string }): ClaudeWireError => ({
    code: "NOT_JSON",
    message: `${what} printed something that is not JSON, beginning \`${text.trim().slice(0, 120)}\``,
  }),
  wrongShape: ({ what, missing }: { what: string; missing: string }): ClaudeWireError => ({
    code: "WRONG_SHAPE",
    message: `${what} printed JSON that carries no ${missing}`,
  }),
} as const;

/** Whether a value is a whole number. A type predicate stays positional: TS1230 refuses one over a destructured binding. */
function isWhole(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** Whether a value is a string. */
function isString(value: unknown): value is string {
  return typeof value === "string";
}

/** Whether a value is a non-empty string. */
function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * One parsed object, or the error naming what the verb printed instead.
 *
 * @param what the verb, as the error names it
 * @param text one line it printed
 * @returns the object
 */
function objectOf({ what, text }: { what: string; text: string }): Result<Bag, ClaudeWireError> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return err(ClaudeWireErrors.notJson({ text, what }));
  }
  if (!isBag(parsed)) {
    return err(ClaudeWireErrors.wrongShape({ missing: "object", what }));
  }
  return ok(parsed);
}

/**
 * One conversation event, each kind carrying exactly its own fields within the app's bounds.
 *
 * @param value anything parsed off the wire
 * @returns the event, or `undefined` for anything else
 */
export function conversationEventOf({ value }: { value: unknown }): ClaudeConversationEvent | undefined {
  if (!isBag(value)) {
    return undefined;
  }
  const { seq, atIso } = value;
  if (!isWhole(seq) || seq < 1 || typeof atIso !== "string") {
    return undefined;
  }
  const kind = value["kind"];
  const turnId = value["turnId"];
  if (kind === "turn-started") {
    const { clientTurnId, text } = value;
    if (!isText(turnId) || !isText(clientTurnId) || !isString(text) || text.length > CLAUDE_TURN_TEXT_MAX_CHARS) {
      return undefined;
    }
    return { atIso, clientTurnId, kind, seq, text, turnId };
  }
  if (kind === "agent-text-delta") {
    const { text } = value;
    if (!isText(turnId) || !isString(text) || text.length > CLAUDE_DELTA_MAX_CHARS) {
      return undefined;
    }
    return { atIso, kind, seq, text, turnId };
  }
  if (kind === "turn-ended") {
    const { stopReason } = value;
    if (!isText(turnId) || !isString(stopReason) || stopReason.length > CLAUDE_NOTE_MAX_CHARS) {
      return undefined;
    }
    return { atIso, kind, seq, stopReason, turnId };
  }
  if (kind === "failure") {
    const { message } = value;
    const named = turnId === undefined || isText(turnId);
    if (!named || !isString(message) || message.length > CLAUDE_NOTE_MAX_CHARS) {
      return undefined;
    }
    return { atIso, kind, message, seq, turnId };
  }
  if (kind === "closed") {
    const { reason } = value;
    if (!isString(reason) || reason.length > CLAUDE_NOTE_MAX_CHARS) {
      return undefined;
    }
    return { atIso, kind, reason, seq };
  }
  return undefined;
}

/**
 * One cut, both counts from 1.
 *
 * @param value anything parsed off the wire
 * @returns the cut, or `undefined`
 */
function cutOf({ value }: { value: unknown }): ClaudeConversationCut | undefined {
  if (!isBag(value)) {
    return undefined;
  }
  const { beforeSeq, droppedEvents } = value;
  if (!isWhole(beforeSeq) || beforeSeq < 1 || !isWhole(droppedEvents) || droppedEvents < 1) {
    return undefined;
  }
  return { beforeSeq, droppedEvents };
}

/**
 * One read, its events strictly rising and its cursor at or past the last of them.
 *
 * @param value anything parsed off the wire
 * @returns the read, or `undefined`
 */
export function conversationReadOf({ value }: { value: unknown }): ClaudeConversationRead | undefined {
  if (!isBag(value)) {
    return undefined;
  }
  const { events, nextAfter } = value;
  if (!isWhole(nextAfter) || nextAfter < 0 || !Array.isArray(events) || events.length > CLAUDE_READ_MAX_EVENTS) {
    return undefined;
  }
  const read: ClaudeConversationEvent[] = [];
  let previous = 0;
  for (const raw of events) {
    const event = conversationEventOf({ value: raw });
    if (event === undefined || event.seq <= previous) {
      return undefined;
    }
    previous = event.seq;
    read.push(event);
  }
  if (previous > nextAfter) {
    return undefined;
  }
  if (value["cut"] === null) {
    return { cut: null, events: read, nextAfter };
  }
  const cut = cutOf({ value: value["cut"] });
  if (cut === undefined) {
    return undefined;
  }
  return { cut, events: read, nextAfter };
}

/**
 * One line `cmux follow` printed.
 *
 * @param line the line, without its newline
 * @returns the item, or why it is not one
 */
export function followItemOf({ line }: { line: string }): Result<ClaudeFollowItem, ClaudeWireError> {
  const what = "cmux follow";
  return objectOf({ text: line, what }).andThen((bag): Result<ClaudeFollowItem, ClaudeWireError> => {
    if (bag["kind"] === "event") {
      const event = conversationEventOf({ value: bag["event"] });
      if (event === undefined) {
        return err(ClaudeWireErrors.wrongShape({ missing: "well-formed conversation event", what }));
      }
      return ok({ event, kind: "event" });
    }
    if (bag["kind"] === "cut") {
      const cut = cutOf({ value: bag });
      if (cut === undefined) {
        return err(ClaudeWireErrors.wrongShape({ missing: "well-formed cut", what }));
      }
      return ok({ ...cut, kind: "cut" });
    }
    return err(ClaudeWireErrors.wrongShape({ missing: "event or cut", what }));
  });
}

/**
 * What `cmux send --message-id` printed.
 *
 * @param out its stdout
 * @returns the accepted turn, or why it is not one
 */
export function sendAcceptedOf({ out }: { out: string }): Result<ClaudeSendAccepted, ClaudeWireError> {
  const what = "cmux send";
  return objectOf({ text: out, what }).andThen((bag): Result<ClaudeSendAccepted, ClaudeWireError> => {
    const { clientTurnId, disposition, turnId } = bag;
    const known = disposition === "started" || disposition === "queued" || disposition === "already-accepted";
    if (!isText(clientTurnId) || !isText(turnId) || !known) {
      return err(ClaudeWireErrors.wrongShape({ missing: "clientTurnId, turnId and disposition", what }));
    }
    return ok({ clientTurnId, disposition, turnId });
  });
}

/**
 * What `cmux stop --turn-id` printed.
 *
 * @param out its stdout
 * @returns the stop, or why it is not one
 */
export function stopAcceptedOf({ out }: { out: string }): Result<ClaudeStopAccepted, ClaudeWireError> {
  const what = "cmux stop";
  return objectOf({ text: out, what }).andThen((bag): Result<ClaudeStopAccepted, ClaudeWireError> => {
    const { disposition, turnId } = bag;
    const known = disposition === "requested" || disposition === "already-ended";
    if (!isText(turnId) || !known) {
      return err(ClaudeWireErrors.wrongShape({ missing: "turnId and disposition", what }));
    }
    return ok({ disposition, turnId });
  });
}

/**
 * What `talk messenger --json` printed — on exit 0 an arm, on exit 1 its own refusal, both on stdout.
 *
 * @param out its stdout
 * @returns the arm or the verb's refusal, or why the output is neither
 */
export function messengerOpenOf({ out }: { out: string }): Result<MessengerOpen, ClaudeWireError> {
  const what = "talk messenger";
  return objectOf({ text: out, what }).andThen((bag): Result<MessengerOpen, ClaudeWireError> => {
    if (bag["ok"] === false) {
      const error = bag["error"];
      if (!isBag(error) || !isText(error["code"]) || typeof error["message"] !== "string") {
        return err(ClaudeWireErrors.wrongShape({ missing: "error code and message", what }));
      }
      return ok({ arm: "refused", code: error["code"], message: error["message"] });
    }
    if (bag["ok"] !== true) {
      return err(ClaudeWireErrors.wrongShape({ missing: "ok flag", what }));
    }
    if (bag["arm"] === "chatgpt") {
      const offer = bag["offer"];
      if (!isBag(offer)) {
        return err(ClaudeWireErrors.wrongShape({ missing: "ChatGPT offer", what }));
      }
      return ok({ arm: "chatgpt", offer });
    }
    if (bag["arm"] === "claude") {
      return claudeArmOf({ bag, what });
    }
    return err(ClaudeWireErrors.wrongShape({ missing: "arm", what }));
  });
}

/**
 * The Claude arm's three parts: why it was picked, the card, and its held history.
 *
 * @param bag the parsed report
 * @param what the verb, as an error names it
 * @returns the arm, or the part it lacks
 */
function claudeArmOf({ bag, what }: { bag: Bag; what: string }): Result<MessengerOpen, ClaudeWireError> {
  const because = bag["selectedBecause"];
  const session = bag["session"];
  const history = conversationReadOf({ value: bag["history"] });
  if (!isBag(because) || (because["code"] !== "SEAT_REFUSED" && because["code"] !== "UNROUTED")) {
    return err(ClaudeWireErrors.wrongShape({ missing: "selectedBecause of SEAT_REFUSED or UNROUTED", what }));
  }
  if (typeof because["message"] !== "string") {
    return err(ClaudeWireErrors.wrongShape({ missing: "selectedBecause message", what }));
  }
  if (!isBag(session) || !isText(session["sessionId"]) || !isText(session["handle"])) {
    return err(ClaudeWireErrors.wrongShape({ missing: "session id and handle", what }));
  }
  if (typeof session["reused"] !== "boolean") {
    return err(ClaudeWireErrors.wrongShape({ missing: "session reused flag", what }));
  }
  if (history === undefined) {
    return err(ClaudeWireErrors.wrongShape({ missing: "well-formed history", what }));
  }
  return ok({
    arm: "claude",
    history,
    selectedBecause: { code: because["code"], message: because["message"] },
    session: { handle: session["handle"], reused: session["reused"], sessionId: session["sessionId"] },
  });
}
