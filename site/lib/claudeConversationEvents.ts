/**
 * The Claude card's conversation events as the page's own typed-conversation stream: the pure half of
 * `./claudeTypedConversation.ts`, so every mapping is tested over literal event sequences.
 *
 * | Card event                         | Page event(s)                                                              |
 * | ---------------------------------- | -------------------------------------------------------------------------- |
 * | `turn-started`                     | `codex-turn started`                                                       |
 * | `agent-text-delta`                 | `written` whole-so-far, `final: false` (its turn's `started` first, once)  |
 * | `turn-ended` with text             | `written` whole, `final: true`, then `codex-turn completed`                |
 * | `turn-ended` `end_turn`            | `completed`, status `completed`                                            |
 * | `turn-ended` `interrupted`/`superseded` | `completed`, status `interrupted`                                     |
 * | `turn-ended`, any other reason     | `completed`, status `failed`, the reason its failure                       |
 * | `failure`                          | `error`; naming a turn the page saw start, also `completed` `failed`       |
 * | `closed`                           | `closed`                                                                   |
 * | a follow's `cut`                   | `error` naming what was dropped                                            |
 *
 * **Journalled once.** The page journals every `written final: true` it is sent into its call file, and its history
 * comes from those call files (`talk thread --json`), never from the card. So an event the card received before this
 * conversation opened is the card's PAST: it moves the state — the turn running, its text so far — and sends the
 * page nothing. Only a LIVE event emits, so a finished answer reaches a page, and its call file, once: by the page
 * that saw it finish. A turn running across the open is shown from its first live event, its `started` and its text
 * so far together, so an answer the last page never saw finish is finished, and journalled, here. Past and live are
 * told apart by the app's own receive instant against the open's, both read off this machine's clock: the history
 * `talk messenger` returns is only the oldest window the card holds, so its cursor cannot say where the past ends.
 */

import type { ClaudeConversationEvent, ClaudeConversationRead, ClaudeFollowItem } from "./claudeConversationWire";
import type { PlanCallEvent } from "./planCallContract";

/** What the adapter knows of the card's conversation. */
export interface ClaudeConversationState {
  /** Events the app received before this instant are the card's past, and send the page nothing. */
  readonly liveFromMs: number;
  /** The turn the card is running now, if any. */
  readonly activeTurnId: string | undefined;
  /** Each turn not yet ended, with its answer so far. */
  readonly answers: ReadonlyMap<string, string>;
  /** Turns whose start the page has been sent. */
  readonly shown: ReadonlySet<string>;
  /** Turns that have ended. */
  readonly completed: ReadonlySet<string>;
}

/** What one step of the reduction gives back: the state after it, and what the page is sent. */
export interface ClaudeConversationStep {
  readonly state: ClaudeConversationState;
  readonly events: readonly PlanCallEvent[];
}

/**
 * The item id an answer is written under on the page — one per turn, since the card's prose for a turn is one message.
 * Prefixed `card:` so it never collides with an item id of the ChatGPT arm's thread.
 *
 * @param turnId the card's turn
 * @returns the page's item id
 */
export function claudeItemIdOf({ turnId }: { turnId: string }): string {
  return `card:${turnId}`;
}

/**
 * The state before anything is known.
 *
 * @param liveFromMs the conversation's open, on this machine's clock
 * @returns the empty state
 */
export function emptyClaudeConversation({ liveFromMs }: { liveFromMs: number }): ClaudeConversationState {
  return { activeTurnId: undefined, answers: new Map(), completed: new Set(), liveFromMs, shown: new Set() };
}

/**
 * Take the held history `talk messenger` returned into the state, sending the page only what ends it: the card's
 * `closed`. Its `cut` is not sent: the window dropping the card's oldest events is how a long-lived card always reads,
 * and the page's history is its call files.
 *
 * @param history the card's held history
 * @param liveFromMs the conversation's open, on this machine's clock
 * @returns the state, and what the page is sent first
 */
export function primeClaudeConversation({
  history,
  liveFromMs,
}: {
  history: ClaudeConversationRead;
  liveFromMs: number;
}): ClaudeConversationStep {
  let state = emptyClaudeConversation({ liveFromMs });
  const seed: PlanCallEvent[] = [];
  for (const event of history.events) {
    const step = reduceClaudeConversationEvent({ event, live: false, state });
    state = step.state;
    seed.push(...step.events);
  }
  return { events: seed, state };
}

/**
 * One line of the follow, folded into the state.
 *
 * @param item what the follow printed
 * @param state the state before it
 * @returns the state after it, and what the page is sent
 */
export function reduceClaudeConversationItem({
  item,
  state,
}: {
  item: ClaudeFollowItem;
  state: ClaudeConversationState;
}): ClaudeConversationStep {
  if (item.kind === "cut") {
    const message = `the Claude card dropped ${String(item.droppedEvents)} event(s) before seq ${String(item.beforeSeq)} before this page read them, so part of an answer may be missing here; the card itself still shows it`;
    return { events: [{ kind: "error", message }], state };
  }
  const receivedMs = Date.parse(item.event.atIso);
  // An instant that does not parse is read as live: a missed answer is worse than one shown twice.
  const live = Number.isNaN(receivedMs) || receivedMs >= state.liveFromMs;
  return reduceClaudeConversationEvent({ event: item.event, live, state });
}

/** How a `turn-ended` stop reason reads as the page's turn status. */
function completionOf({ stopReason }: { stopReason: string }): {
  readonly status: "completed" | "interrupted" | "failed";
  readonly failure: string | null;
} {
  if (stopReason === "end_turn") {
    return { failure: null, status: "completed" };
  }
  if (stopReason === "interrupted" || stopReason === "superseded") {
    return { failure: null, status: "interrupted" };
  }
  return { failure: stopReason, status: "failed" };
}

/**
 * One card event, past or live.
 *
 * @param event the card's event
 * @param live whether the app received it after this conversation opened
 * @param state the state before it
 * @returns the state after it, and what the page is sent — nothing for a past event but `closed`
 */
function reduceClaudeConversationEvent({
  event,
  live,
  state,
}: {
  event: ClaudeConversationEvent;
  live: boolean;
  state: ClaudeConversationState;
}): ClaudeConversationStep {
  if (event.kind === "closed") {
    return { events: [{ kind: "closed", reason: `the Claude card closed: ${event.reason}` }], state };
  }
  if (event.kind === "failure") {
    return failed({ event, live, state });
  }
  const { turnId } = event;
  if (state.completed.has(turnId)) {
    return { events: [], state };
  }
  const shown = new Set(state.shown);
  const events: PlanCallEvent[] = [];
  if (live && !shown.has(turnId)) {
    shown.add(turnId);
    events.push({ kind: "codex-turn", phase: "started", turnId });
  }
  const answers = new Map(state.answers);
  const sofar = answers.get(turnId);
  if (event.kind === "turn-started") {
    answers.set(turnId, "");
    return { events, state: { ...state, activeTurnId: turnId, answers, shown } };
  }
  if (event.kind === "agent-text-delta") {
    let text = event.text;
    if (sofar !== undefined) {
      text = `${sofar}${event.text}`;
    }
    answers.set(turnId, text);
    if (live && event.text !== "") {
      events.push({ final: false, itemId: claudeItemIdOf({ turnId }), kind: "written", text, turnId });
    }
    return { events, state: { ...state, activeTurnId: turnId, answers, shown } };
  }
  answers.delete(turnId);
  const completed = new Set(state.completed);
  completed.add(turnId);
  let activeTurnId = state.activeTurnId;
  if (activeTurnId === turnId) {
    activeTurnId = undefined;
  }
  if (live) {
    if (sofar !== undefined && sofar.trim() !== "") {
      events.push({ final: true, itemId: claudeItemIdOf({ turnId }), kind: "written", text: sofar, turnId });
    }
    events.push({ ...completionOf({ stopReason: event.stopReason }), kind: "codex-turn", phase: "completed", turnId });
  }
  return { events, state: { ...state, activeTurnId, answers, completed, shown } };
}

/**
 * A card failure: an `error` on the page, and when it names a turn the page saw start, that turn completed `failed`,
 * so the box stops showing an answer being written.
 *
 * @param event the failure
 * @param live whether it arrived after this conversation opened
 * @param state the state before it
 * @returns the state after it, and what the page is sent
 */
function failed({
  event,
  live,
  state,
}: {
  event: Extract<ClaudeConversationEvent, { kind: "failure" }>;
  live: boolean;
  state: ClaudeConversationState;
}): ClaudeConversationStep {
  const { turnId } = event;
  if (turnId === undefined || state.completed.has(turnId)) {
    return { events: live ? [{ kind: "error", message: event.message }] : [], state };
  }
  const answers = new Map(state.answers);
  answers.delete(turnId);
  const completed = new Set(state.completed);
  completed.add(turnId);
  let activeTurnId = state.activeTurnId;
  if (activeTurnId === turnId) {
    activeTurnId = undefined;
  }
  const next = { ...state, activeTurnId, answers, completed };
  if (!live) {
    return { events: [], state: next };
  }
  const events: PlanCallEvent[] = [{ kind: "error", message: event.message }];
  if (state.shown.has(turnId)) {
    events.push({ failure: event.message, kind: "codex-turn", phase: "completed", status: "failed", turnId });
  }
  return { events, state: next };
}
