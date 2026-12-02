/**
 * The orb messenger's typed conversation on the Claude arm: the owner's words go into a Claude card the desktop app
 * hosts in plain view, and its answer streams back onto the page. `talk messenger` picked this arm and seated or
 * reused the card; this holds it for one page.
 *
 * It is a {@link TypedConversation} like the ChatGPT arm's `TypedPlanSession`, so the registry, the events and say
 * routes and the arbiter read it unchanged. What differs is where the work runs: nothing of the card's runs in this
 * server. A send is `cmux send`, the answer is `cmux follow` read line by line, and a page Stop is `cmux stop` on the
 * running turn (`./claudeConversationPort.ts`). The card's tools run in the card, so the page is offered none.
 *
 * - **One message at a time**, as the ChatGPT arm: a send while an answer is being written is refused, and the same
 *   page id again answers with the first send's outcome and starts nothing.
 * - **Letting go is not closing.** {@link ClaudeTypedConversation.stop} — a newer typed open, the absent stream, the
 *   ceiling, the server's exit — only stops reading the card. {@link ClaudeTypedConversation.end}, the page's Stop,
 *   first stops the card's running turn, bounded, then lets go. Neither runs `cmux close`: the card is the owner's.
 * - **The card closing** ends this conversation with the card's reason.
 *
 * Rule 2: the only children are the three verbs, each bounded, the follow killed whenever this ends.
 */
import type { Result } from "neverthrow";

import {
  type ClaudeConversationState,
  primeClaudeConversation,
  reduceClaudeConversationItem,
} from "./claudeConversationEvents";
import type { ClaudeConversationPort } from "./claudeConversationPort";
import { type ClaudeConversationRead, followItemOf } from "./claudeConversationWire";
import { PLAN_CALL_LIMITS, type PlanCallEvent, type SequencedEvent } from "./planCallContract";
import type { FollowError, FollowHandle } from "./spawnFollowVerb";
import { TYPED_UNSURE_HOLD_MS } from "./talkArbiter";
import { PlanEventRing } from "./talkPlanEventRing";
import type { CallClock } from "./talkPlanStart";
import { STILL_REPLYING } from "./talkTypedSession";
import type { TypedConversation, TypedSayOutcome } from "./typedConversation";

/** What a Claude typed conversation is made from. */
export interface ClaudeTypedConversationInput {
  /** The console's id for it. */
  readonly id: string;
  /** The card's app handle, as `talk messenger` printed it. */
  readonly handle: string;
  /** The card's held history `talk messenger` printed, read as the card's past. */
  readonly history: ClaudeConversationRead;
  readonly port: ClaudeConversationPort;
  readonly clock: CallClock;
  /** Told once, as it ends, so the registry forgets it. */
  readonly onEnded: (input: { id: string }) => void;
}

/** The Claude arm of {@link TypedConversation}. */
export class ClaudeTypedConversation implements TypedConversation {
  readonly id: string;
  readonly madeMs: number;
  private readonly handle: string;
  private readonly port: ClaudeConversationPort;
  private readonly clock: CallClock;
  private readonly onEnded: (input: { id: string }) => void;
  private readonly events = new PlanEventRing();
  private state: ClaudeConversationState;
  /** Every send by the page's id, kept so a retried one answers with the first's outcome. */
  private readonly said = new Map<string, Promise<TypedSayOutcome>>();
  /** A `cmux send` is out and unanswered. */
  private sending = false;
  /** Turns the card accepted that have not ended, so a second send waits even before the card says it started. */
  private readonly accepted = new Set<string>();
  /** When a send's fate went unknown, until the card next starts a turn. */
  private unsureSinceMs: number | undefined = undefined;
  private lastActiveMs: number;
  private follower: FollowHandle | undefined = undefined;
  private endedReason: string | undefined = undefined;
  private cancelAbsent: (() => void) | undefined = undefined;
  private readonly cancelLifetime: () => void;

  /**
   * Hold the card: take its history in as the past, then follow it from there.
   *
   * @param input what it is made from
   */
  constructor(input: ClaudeTypedConversationInput) {
    this.id = input.id;
    this.handle = input.handle;
    this.port = input.port;
    this.clock = input.clock;
    this.onEnded = input.onEnded;
    this.madeMs = input.clock.nowMs();
    this.lastActiveMs = this.madeMs;
    const primed = primeClaudeConversation({ history: input.history, liveFromMs: this.madeMs });
    this.state = primed.state;
    this.cancelLifetime = this.clock.after({
      ms: PLAN_CALL_LIMITS.lifetimeMs,
      run: () => {
        this.stop({ reason: "the typed conversation reached its 90-minute ceiling" });
      },
    });
    this.publish({ events: primed.events });
    if (this.endedReason !== undefined) {
      return;
    }
    this.follower = this.port.follow({
      after: input.history.nextAfter,
      boundMs: PLAN_CALL_LIMITS.lifetimeMs,
      handle: this.handle,
      onEnd: (outcome) => {
        this.followEnded({ outcome });
      },
      onLine: (line) => {
        this.line({ line });
      },
    });
    this.armAbsent();
  }

  /**
   * A typed conversation is on the typed surface.
   *
   * @returns `typed`
   */
  get surface(): "voice" | "typed" {
    return "typed";
  }

  /**
   * When this conversation was last active: a send pressed, or a turn of the card started, written or ended.
   *
   * @returns the instant, on the server's clock
   */
  get activityMs(): number {
    return this.lastActiveMs;
  }

  /**
   * Whether a message is being sent or answered now.
   *
   * @returns whether a send is out, the card runs a turn, an accepted one has not ended, or a send of unknown fate
   *   may have started one the card has not shown yet
   */
  get replying(): boolean {
    const unsure = this.unsureSinceMs !== undefined && this.clock.nowMs() - this.unsureSinceMs < TYPED_UNSURE_HOLD_MS;
    return this.sending || unsure || this.state.activeTurnId !== undefined || this.accepted.size > 0;
  }

  /**
   * Whether it has ended.
   *
   * @returns true once it has let the card go
   */
  get ended(): boolean {
    return this.endedReason !== undefined;
  }

  /**
   * Why it ended.
   *
   * @returns the reason its `closed` carried, or `undefined` while it is held
   */
  get endedBecause(): string | undefined {
    return this.endedReason;
  }

  /**
   * Send one message the owner typed into the card. The same `messageId` again answers with the first send's outcome
   * and starts nothing; the card keys the turn by it too, so even a retry that reached it twice starts one turn.
   *
   * @param messageId the page's own id for this message
   * @param text what the owner typed, already bounded by the say route
   * @returns how it landed
   */
  async say({ messageId, text }: { messageId: string; text: string }): Promise<TypedSayOutcome> {
    this.lastActiveMs = this.clock.nowMs();
    const earlier = this.said.get(messageId);
    if (earlier !== undefined) {
      return earlier;
    }
    const refusal = this.sayRefusal({ text });
    if (refusal !== undefined) {
      return { kind: "refused", reason: refusal };
    }
    // Recorded before the first await, so a retry arriving while this one is out answers with it.
    const outcome = this.send({ messageId, text });
    this.said.set(messageId, outcome);
    return outcome;
  }

  /**
   * Listen for events after a cursor, replaying what is still held.
   *
   * @param after the last sequence number the stream saw, `0` for none
   * @param listener told each event
   * @returns the replay, and the function that stops listening
   */
  subscribe({ after, listener }: { after: number; listener: (event: SequencedEvent) => void }): {
    readonly replay: readonly SequencedEvent[];
    readonly unsubscribe: () => void;
  } {
    this.cancelAbsent?.();
    this.cancelAbsent = undefined;
    return this.events.listen({
      after,
      listener,
      onEmpty: () => {
        this.armAbsent();
      },
    });
  }

  /**
   * The page's Stop: stop the card's running turn, bounded, then let the card go. The card stays open.
   *
   * @param reason why, as the page's `closed` says
   * @returns once the turn's stop has answered, or failed, and the card is let go
   */
  async end({ reason }: { reason: string }): Promise<void> {
    const turnId = this.runningTurn();
    if (!this.ended && turnId !== undefined) {
      const stopped = await this.port.stopTurn({ handle: this.handle, turnId });
      if (stopped.kind === "failed") {
        this.publish({
          events: [{ kind: "error", message: `the Claude card's answer was not stopped: ${stopped.reason}` }],
        });
      }
    }
    this.stop({ reason });
  }

  /**
   * Let the card go now: stop reading it and emit `closed`, once. Synchronous, so a server exit can call it; the card
   * and any turn it runs are left as they are.
   *
   * @param reason what the page's `closed` says
   */
  stop({ reason }: { reason: string }): void {
    if (this.endedReason !== undefined) {
      return;
    }
    this.endedReason = reason;
    this.follower?.kill();
    this.follower = undefined;
    this.cancelLifetime();
    this.cancelAbsent?.();
    this.cancelAbsent = undefined;
    this.events.push({ event: { kind: "closed", reason }, telemetry: false });
    this.onEnded({ id: this.id });
  }

  /** Kill the follow at once, for a server ending on a signal that may never reach an `exit` event. */
  killNow(): void {
    this.follower?.kill();
  }

  /**
   * The turn a page Stop stops: the one running, else one accepted the card has not started yet.
   *
   * @returns the turn, or `undefined` when none
   */
  private runningTurn(): string | undefined {
    if (this.state.activeTurnId !== undefined) {
      return this.state.activeTurnId;
    }
    return [...this.accepted][0];
  }

  /**
   * Why a send cannot go now, or `undefined` when it can.
   *
   * @param text what the owner typed
   * @returns the reason, in a sentence the page shows
   */
  private sayRefusal({ text }: { text: string }): string | undefined {
    if (this.endedReason !== undefined) {
      return `the typed conversation has ended: ${this.endedReason}`;
    }
    if (text.trim() === "") {
      return "there is nothing to send";
    }
    if (this.replying) {
      return STILL_REPLYING;
    }
    return undefined;
  }

  /**
   * Run the send and read how it landed.
   *
   * @param messageId the page's id, the card's client key for the turn
   * @param text what the owner typed
   * @returns how it landed
   */
  private async send({ messageId, text }: { messageId: string; text: string }): Promise<TypedSayOutcome> {
    this.sending = true;
    try {
      const sent = await this.port.send({ handle: this.handle, messageId, text });
      if (sent.kind === "refused") {
        return sent;
      }
      if (sent.kind === "ambiguous") {
        this.unsureSinceMs = this.clock.nowMs();
        return sent;
      }
      const { turnId } = sent.accepted;
      if (!this.state.completed.has(turnId)) {
        this.accepted.add(turnId);
      }
      return { kind: "accepted", turnId };
    } finally {
      this.sending = false;
    }
  }

  /**
   * One line of the follow, folded in.
   *
   * @param line what the follow printed
   */
  private line({ line }: { line: string }): void {
    if (this.ended) {
      return;
    }
    const item = followItemOf({ line });
    if (item.isErr()) {
      this.publish({
        events: [{ kind: "error", message: `a line of the Claude card could not be read: ${item.error.message}` }],
      });
      return;
    }
    if (item.value.kind === "cut") {
      // A cut may have swallowed an accepted turn's end; holding it would refuse every send after.
      this.accepted.clear();
    } else if (item.value.event.kind === "turn-started") {
      this.unsureSinceMs = undefined;
    }
    const step = reduceClaudeConversationItem({ item: item.value, state: this.state });
    this.state = step.state;
    for (const turnId of this.accepted) {
      if (this.state.completed.has(turnId)) {
        this.accepted.delete(turnId);
      }
    }
    this.publish({ events: step.events });
  }

  /**
   * Emit what the page is sent: a partial answer on the telemetry ring, so a long one never crowds the replay; the
   * card's `closed` as this conversation's own end.
   *
   * @param events the page events, in order
   */
  private publish({ events }: { events: readonly PlanCallEvent[] }): void {
    for (const event of events) {
      if (this.ended) {
        return;
      }
      if (event.kind === "closed") {
        this.stop({ reason: event.reason });
        return;
      }
      if (event.kind === "codex-turn" || event.kind === "written") {
        this.lastActiveMs = this.clock.nowMs();
      }
      const partial = event.kind === "written" && !event.final;
      this.events.push({ event, telemetry: partial });
    }
  }

  /**
   * The follow ended on its own: the card closed (its `closed` has ended this already), or the follow failed.
   *
   * @param outcome how it ended
   */
  private followEnded({ outcome }: { outcome: Result<void, FollowError> }): void {
    this.follower = undefined;
    if (outcome.isErr()) {
      this.stop({ reason: `the Claude card could not be read any more: ${outcome.error.message}` });
      return;
    }
    this.stop({ reason: "the Claude card's follow ended" });
  }

  /** Start the absent-stream timer, once: a page gone past the grace lets the card go. */
  private armAbsent(): void {
    if (this.ended || this.cancelAbsent !== undefined || this.events.listening()) {
      return;
    }
    this.cancelAbsent = this.clock.after({
      ms: PLAN_CALL_LIMITS.streamAbsentMs,
      run: () => {
        this.stop({ reason: "the console's event stream was gone for 30 seconds" });
      },
    });
  }
}
