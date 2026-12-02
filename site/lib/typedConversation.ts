/**
 * What the console holds of a typed conversation, whichever provider answers it: the ChatGPT arm's
 * `TypedPlanSession` (`./talkTypedSession.ts`) and the Claude arm's `ClaudeTypedConversation`
 * (`./claudeTypedConversation.ts`) both satisfy it, so the registry, the events and say routes and the arbiter read
 * one shape and never ask which class they hold.
 */
import type { SequencedEvent } from "./planCallContract";

/**
 * How one message landed: `accepted` with the turn it started; `refused` with nothing started; `ambiguous` when
 * the provider may have started it — no answer came in time — so the page says so rather than sending it again.
 */
export type TypedSayOutcome =
  | { readonly kind: "accepted"; readonly turnId: string }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "ambiguous"; readonly reason: string };

/** One typed conversation the console holds. */
export interface TypedConversation {
  /** The console's id for it — what the events, say and stop routes take. */
  readonly id: string;
  /** Always the typed surface. */
  readonly surface: "voice" | "typed";
  /** When it was made, on the server's clock. */
  readonly madeMs: number;
  /** When it was last active — a send, a turn notice or a written piece — on the server's clock. */
  readonly activityMs: number;
  /** Whether a send is out or an answer is being written. */
  readonly replying: boolean;
  /** Send one message the owner typed, keyed by the page's own id so a retry starts nothing twice. */
  readonly say: (input: { messageId: string; text: string }) => Promise<TypedSayOutcome>;
  /** Listen for events after a cursor, replaying what is still held. */
  readonly subscribe: (input: { after: number; listener: (event: SequencedEvent) => void }) => {
    readonly replay: readonly SequencedEvent[];
    readonly unsubscribe: () => void;
  };
  /** Let it go now, emitting `closed` once; synchronous, so a server exit can call it. */
  readonly stop: (input: { reason: string }) => void;
}
