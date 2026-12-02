/**
 * The CLI's half of a Messenger conversation: the four conversation requests to the desktop app's control plane
 * (`./appProtocol.ts`), and the follow loop that turns its long-poll reads into one stream of events. The app hosts
 * the card and runs the model where the owner can see it (rule 2); this module only types into that card and reads
 * it back, over the same owner-only socket every app verb uses.
 *
 * Only the owner's own terminal, or the Messenger page it serves, may open a turn: a turn is the OWNER speaking, so
 * a call from inside any session — the supervisor's included — is refused before the turn request is sent
 * ({@link conversationCallerRefusal}); the verbs ask the same of a stop, which acts on the owner's turn. A follow and a
 * history read only read, so they ask nothing of the caller.
 */
import { err, ok, type Result } from "#lib/result.js";
import type { SupervisorSessionDetection } from "../supervisor/session.js";
import { APP_SESSION_HANDLE_PREFIX, type AppHarnessResponse } from "./appProtocol.js";
import type { AppTransport, AppTransportFailure } from "./appSocketTransport.js";
import {
  CONVERSATION_WAIT_MAX_MS,
  type ConversationEvent,
  type ConversationRead,
  type ConversationStopDisposition,
  type ConversationTurnDisposition,
} from "./conversationWire.js";
import type { MessageCaller } from "./messageArrows.js";

/** How long past its own wait a read may take before the app is called unresponsive. */
const READ_GRACE_MS = 5_000;

/** How long a turn start, a stop or a history read may take: each is one registry step in the app. */
const STEP_TIMEOUT_MS = 30_000;

/** Why a conversation request failed. */
export type AppConversationError =
  | { readonly code: "APP_UNREACHABLE"; readonly message: string }
  /** The app refused the request; `refusalCode` is its protocol code (`CONVERSATION_UNSUPPORTED`, …). */
  | { readonly code: "APP_REFUSED"; readonly refusalCode: string; readonly message: string }
  /** The app answered `BAD_REQUEST` to a conversation request: it was built before conversations. */
  | { readonly code: "APP_PREDATES_CONVERSATION"; readonly message: string }
  | { readonly code: "APP_MALFORMED"; readonly message: string }
  | { readonly code: "UNEXPECTED_ANSWER"; readonly message: string }
  /** A turn was asked from inside a session, which may not speak as the owner. */
  | { readonly code: "CALLER_NOT_OWNER"; readonly message: string };

/**
 * The one place each {@link AppConversationError} is built.
 * @internal exported for its unit test, which builds the error it expects the same way
 */
export const AppConversationErrors = {
  callerNotOwner: ({ detail }: { detail: string }): AppConversationError => ({
    code: "CALLER_NOT_OWNER",
    message: `a Messenger turn is the owner's own words, so only the owner's terminal or the Messenger page may send one; ${detail}`,
  }),
  fromTransport: ({ failure, kind }: { failure: AppTransportFailure; kind: string }): AppConversationError => {
    if (failure.kind === "unreachable") {
      return { code: "APP_UNREACHABLE", message: failure.message };
    }
    if (failure.kind === "malformed") {
      return { code: "APP_MALFORMED", message: failure.message };
    }
    if (failure.code === "BAD_REQUEST") {
      return {
        code: "APP_PREDATES_CONVERSATION",
        message: `the desktop app refused ${kind}: it predates Messenger conversations, so update the Slopweaver desktop app`,
      };
    }
    return { code: "APP_REFUSED", message: failure.message, refusalCode: failure.code };
  },
  unexpected: ({ asked, answered }: { asked: string; answered: string }): AppConversationError => ({
    code: "UNEXPECTED_ANSWER",
    message: `the desktop app answered ${asked} with ${answered}`,
  }),
} as const;

/**
 * The app's own id for a session, from a handle or a bare id.
 *
 * @param handle `app:<id>` or the id
 * @returns the id
 */
export function appSessionIdOf({ handle }: { handle: string }): string {
  return handle.startsWith(APP_SESSION_HANDLE_PREFIX) ? handle.slice(APP_SESSION_HANDLE_PREFIX.length) : handle;
}

/**
 * Why this caller may not open a Messenger turn: any session at all, one whose claim did not verify, or a Claude Code
 * or Codex session outside cmux and the app, which the message arrows read as no session.
 *
 * @param caller who is sending, as far as this process can establish (`./messageArrowGuard.ts`)
 * @param detection the Claude Code or Codex session this process's environment names, if any
 * @returns the refusal, or `undefined` for the owner's own terminal
 */
export function conversationCallerRefusal({
  caller,
  detection,
}: {
  caller: MessageCaller;
  detection: SupervisorSessionDetection;
}): AppConversationError | undefined {
  if (caller.kind === "none") {
    return agentSessionRefusal({ detection });
  }
  if (caller.kind === "session") {
    return AppConversationErrors.callerNotOwner({
      detail: `this runs inside ${caller.host} session ${caller.id}, so report to the supervisor instead`,
    });
  }
  return AppConversationErrors.callerNotOwner({ detail: `who is sending cannot be said (${caller.why})` });
}

/** Refuse a process its environment places inside a Claude Code or Codex session, wherever that session runs. */
function agentSessionRefusal({
  detection,
}: {
  detection: SupervisorSessionDetection;
}): AppConversationError | undefined {
  if (detection.kind === "missing") {
    return undefined;
  }
  const sessions = detection.kind === "active" ? [detection.session] : detection.sessions;
  const named = sessions.map((session) => `${session.host} session ${session.id}`).join(" and ");
  return AppConversationErrors.callerNotOwner({
    detail: `this runs inside ${named}, so report to the supervisor instead`,
  });
}

/** Ask once, and read the one answer kind expected. */
async function ask<T>({
  transport,
  request,
  timeoutMs,
  pick,
}: {
  transport: AppTransport;
  request: Parameters<AppTransport>[0]["request"];
  timeoutMs: number;
  pick: (response: AppHarnessResponse) => T | undefined;
}): Promise<Result<T, AppConversationError>> {
  const answered = await transport({ request, timeoutMs });
  if (answered.isErr()) {
    return err(AppConversationErrors.fromTransport({ failure: answered.error, kind: request.kind }));
  }
  const picked = pick(answered.value);
  if (picked === undefined) {
    return err(AppConversationErrors.unexpected({ answered: answered.value.kind, asked: request.kind }));
  }
  return ok(picked);
}

/** The read a `conversation.events` answer carries. */
function readOf({ response }: { response: AppHarnessResponse }): ConversationRead | undefined {
  if (response.kind !== "conversation.events") {
    return undefined;
  }
  return { cut: response.cut, events: response.events, nextAfter: response.nextAfter };
}

/**
 * Open the owner's turn in a Messenger card. A repeat under the same key answers the turn already accepted.
 *
 * @param transport the request channel to the app
 * @param sessionId the card's app session id
 * @param clientTurnId the caller's key for this turn, which makes a retry safe
 * @param text what the owner typed
 * @returns the turn's id and whether it started, queued or was already accepted
 */
export async function startAppConversationTurn({
  transport,
  sessionId,
  clientTurnId,
  text,
}: {
  transport: AppTransport;
  sessionId: string;
  clientTurnId: string;
  text: string;
}): Promise<
  Result<{ readonly turnId: string; readonly disposition: ConversationTurnDisposition }, AppConversationError>
> {
  return ask({
    pick: (response) =>
      response.kind === "conversation.turn-accepted"
        ? { disposition: response.disposition, turnId: response.turnId }
        : undefined,
    request: { clientTurnId, kind: "conversation.turn.start", sessionId, text },
    timeoutMs: STEP_TIMEOUT_MS,
    transport,
  });
}

/**
 * Stop the running Messenger turn, leaving the card open.
 *
 * @param transport the request channel to the app
 * @param sessionId the card's app session id
 * @param turnId the turn to stop, as its start answered it
 * @returns whether the stop was asked for or the turn had already ended
 */
export async function stopAppConversationTurn({
  transport,
  sessionId,
  turnId,
}: {
  transport: AppTransport;
  sessionId: string;
  turnId: string;
}): Promise<Result<ConversationStopDisposition, AppConversationError>> {
  return ask({
    pick: (response) => (response.kind === "conversation.turn-stopped" ? response.disposition : undefined),
    request: { kind: "conversation.turn.stop", sessionId, turnId },
    timeoutMs: STEP_TIMEOUT_MS,
    transport,
  });
}

/**
 * One read past a cursor: at once when the app holds news, else once the conversation moves or `waitMs` passes.
 *
 * @param transport the request channel to the app
 * @param sessionId the card's app session id
 * @param after the last `seq` the caller has, 0 before any
 * @param waitMs how long the app may hold the read, at most {@link CONVERSATION_WAIT_MAX_MS}
 * @returns the read
 */
async function readAppConversation({
  transport,
  sessionId,
  after,
  waitMs,
}: {
  transport: AppTransport;
  sessionId: string;
  after: number;
  waitMs: number;
}): Promise<Result<ConversationRead, AppConversationError>> {
  return ask({
    pick: (response) => readOf({ response }),
    request: { after, kind: "conversation.events.read", sessionId, waitMs },
    timeoutMs: waitMs + READ_GRACE_MS,
    transport,
  });
}

/**
 * Every event the app still holds for a Messenger conversation, oldest first, at once.
 *
 * @param transport the request channel to the app
 * @param sessionId the card's app session id
 * @returns the read, its `cut` naming what the bounded window already dropped
 */
export async function readAppConversationHistory({
  transport,
  sessionId,
}: {
  transport: AppTransport;
  sessionId: string;
}): Promise<Result<ConversationRead, AppConversationError>> {
  return ask({
    pick: (response) => readOf({ response }),
    request: { kind: "conversation.history.read", sessionId },
    timeoutMs: STEP_TIMEOUT_MS,
    transport,
  });
}

/** What a follow hands its caller, in order: each event, and each loss the app declared before one. */
export type ConversationFollowItem =
  | { readonly kind: "event"; readonly event: ConversationEvent }
  | { readonly kind: "cut"; readonly beforeSeq: number; readonly droppedEvents: number };

/**
 * Follow a Messenger conversation from a cursor until it closes: every event past `after`, in order, with each loss
 * the app's bounded window declared, read in long polls so nothing is asked of the app between events. A cursor
 * already at the `closed` event is answered with that event again, which is what ends the follow.
 *
 * @param transport the request channel to the app
 * @param sessionId the card's app session id
 * @param after the last `seq` the caller already has, 0 for the whole held conversation
 * @param emit told each item as it arrives
 * @param waitMs how long each read may be held, {@link CONVERSATION_WAIT_MAX_MS} unless a test shortens it
 * @returns the cursor of the `closed` event that ended it, or the failure that stopped the follow
 */
export async function followAppConversation({
  transport,
  sessionId,
  after,
  emit,
  waitMs = CONVERSATION_WAIT_MAX_MS,
}: {
  transport: AppTransport;
  sessionId: string;
  after: number;
  emit: (item: ConversationFollowItem) => void;
  waitMs?: number;
}): Promise<Result<number, AppConversationError>> {
  let cursor = after;
  for (;;) {
    const read = await readAppConversation({ after: cursor, sessionId, transport, waitMs });
    if (read.isErr()) {
      return err(read.error);
    }
    const { cut, events, nextAfter } = read.value;
    if (cut !== null) {
      emit({ beforeSeq: cut.beforeSeq, droppedEvents: cut.droppedEvents, kind: "cut" });
    }
    for (const event of events) {
      emit({ event, kind: "event" });
      if (event.kind === "closed") {
        return ok(event.seq);
      }
    }
    cursor = nextAfter;
  }
}
