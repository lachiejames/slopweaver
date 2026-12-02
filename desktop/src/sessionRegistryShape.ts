/**
 * The shape of the control plane's memory of the sessions it hosts: an entry, the registry, the events the reducer
 * takes and the step it answers, and how a handle addresses an entry. The reducer that moves it is
 * `sessionRegistry.ts`; this module holds no delivery rule.
 */
import type { ConversationLog } from "./conversationLog";
import type { ConversationStopDisposition, ConversationTurnDisposition } from "./conversationWire";
import type { AppSessionFacts } from "./pictureWire";
import type {
  AppHarnessDelivery,
  AppHarnessRefusalCode,
  AppLaunchSpec,
  AppSessionSnapshot,
} from "./sessionControlProtocol";
import { APP_SESSION_HANDLE_PREFIX } from "./sessionControlProtocol";
import type { SessionUsageState } from "./sessionUsage";
import type { FromWorker, ToWorker } from "./sessionWorker/workerWire";

/** A Messenger conversation turn a prompt opens: what its `turn-started` event names. */
export interface PromptTurn {
  readonly turnId: string;
  readonly clientTurnId: string;
}

/** One message held for the running turn's end: its text, and the conversation turn it opens when it is one. */
export interface PendingPrompt {
  readonly text: string;
  readonly turn?: PromptTurn;
}

/** One hosted session: what the card shows, and the messages held for the turn's end. */
export interface RegistryEntry {
  readonly snapshot: AppSessionSnapshot;
  /** The token a `launch.deliver` or `launch.abort` must present; cleared once the launch is settled. */
  readonly launchToken: string | undefined;
  /** Messages waiting for the running turn to end, in the order they will be sent. */
  readonly pending: readonly PendingPrompt[];
  /** How many of `pending`, from its front, are `now` messages: they go ahead of every `later` one held. */
  readonly urgent: number;
  /** What the session has spent in this run of the app, beside the card rather than on it. */
  readonly usage: SessionUsageState;
  /** Which tools the session has called in this run of the app, as a `picture.read` answers them. */
  readonly facts: AppSessionFacts;
  /**
   * The vendor's own id for the session, from its worker's `ready` report; `undefined` until it reports one. Held off
   * the snapshot on purpose: it is what a `session.origin` claim is compared against, so no list, card, picture, usage
   * report or log line the app renders may carry it (`sessionOrigin.ts`).
   */
  readonly vendorSessionId: string | undefined;
  /**
   * The Messenger conversation, for a session launched with purpose `messenger`; `undefined` on every other session,
   * which no conversation request reaches (`conversationLog.ts`).
   */
  readonly conversation: ConversationLog | undefined;
}

/** Every hosted session, by the control plane's id. */
export type SessionRegistry = ReadonlyMap<string, RegistryEntry>;

/** What can happen to a session. */
export type RegistryEvent =
  | {
      readonly kind: "prepared";
      readonly sessionId: string;
      readonly launchToken: string;
      readonly spec: AppLaunchSpec;
      readonly atIso: string;
    }
  | { readonly kind: "launch-settled"; readonly sessionId: string }
  | {
      readonly kind: "message";
      readonly sessionId: string;
      readonly text: string;
      readonly delivery: AppHarnessDelivery;
      readonly atIso: string;
    }
  /**
   * The owner's typed turn into a Messenger card under the caller's key, held like a `later` message; `turnId` is the
   * id a new turn takes, minted by the caller so the reducer stays free of randomness.
   */
  | {
      readonly kind: "conversation-turn";
      readonly sessionId: string;
      readonly turnId: string;
      readonly clientTurnId: string;
      readonly text: string;
      readonly atIso: string;
    }
  /** Stop the running Messenger turn `turnId` names, leaving the card open. */
  | { readonly kind: "conversation-stop"; readonly sessionId: string; readonly turnId: string }
  | { readonly kind: "interrupt"; readonly sessionId: string }
  | { readonly kind: "stopping"; readonly sessionId: string; readonly atIso: string }
  | { readonly kind: "worker"; readonly report: FromWorker; readonly atIso: string }
  | { readonly kind: "gone"; readonly sessionId: string; readonly failed: boolean; readonly atIso: string };

/** One instruction for one session's worker. */
export interface WorkerSend {
  readonly sessionId: string;
  readonly instruction: ToWorker;
}

/** What one event did: the next registry, what to send, and whether a message the caller sent was refused. */
export interface RegistryStep {
  readonly registry: SessionRegistry;
  readonly sends: readonly WorkerSend[];
  /** Set only for a `message` or a conversation request the registry would not take, saying why. */
  readonly refusal?: { readonly code: RegistryRefusalCode; readonly message: string };
  /** Set only for a `message`: whether it cancelled a running turn. */
  readonly interrupted?: boolean;
  /** Set only for a `message`: whether another turn runs before it, rather than it being sent now or next. */
  readonly queued?: boolean;
  /** Set only for a `conversation-turn` it took: the turn's id and what became of it. */
  readonly accepted?: { readonly turnId: string; readonly disposition: ConversationTurnDisposition };
  /** Set only for a `conversation-stop` it took: what the stop did. */
  readonly stopped?: ConversationStopDisposition;
}

/** Why the registry would not take a message or a conversation request. */
export type RegistryRefusalCode = Extract<
  AppHarnessRefusalCode,
  | "SESSION_NOT_FOUND"
  | "DELIVERY_UNSUPPORTED"
  | "CONVERSATION_UNSUPPORTED"
  | "CLIENT_TURN_CONFLICT"
  | "TURN_NOT_CURRENT"
  | "CONVERSATION_FULL"
>;

/** The registry before any session. */
export const EMPTY_REGISTRY: SessionRegistry = new Map();

/**
 * The handle a session is addressed by.
 *
 * @param sessionId the control plane's id
 * @returns `app:` and the id
 */
export function appHandleOf({ sessionId }: { sessionId: string }): string {
  return `${APP_SESSION_HANDLE_PREFIX}${sessionId}`;
}

/**
 * The session a handle or a bare id names, when the registry holds it.
 *
 * @param registry the sessions
 * @param handle `app:<id>` or the id itself
 * @returns the entry, or `undefined`
 */
export function entryForHandle({
  registry,
  handle,
}: {
  registry: SessionRegistry;
  handle: string;
}): RegistryEntry | undefined {
  const id = handle.startsWith(APP_SESSION_HANDLE_PREFIX) ? handle.slice(APP_SESSION_HANDLE_PREFIX.length) : handle;
  return registry.get(id);
}

/**
 * The registry with one entry changed, or the same registry when it holds no such session.
 *
 * @param sessionId the entry to change
 * @param change what to make of that entry
 * @returns a new registry carrying the changed entry, or the one given when the id is unknown
 */
export function withEntry({
  registry,
  sessionId,
  change,
}: {
  registry: SessionRegistry;
  sessionId: string;
  change: (entry: RegistryEntry) => RegistryEntry;
}): SessionRegistry {
  const entry = registry.get(sessionId);
  if (entry === undefined) {
    return registry;
  }
  const next = new Map(registry);
  next.set(sessionId, change(entry));
  return next;
}

/**
 * The entry with its Messenger conversation changed, or the same entry when it holds none.
 *
 * @param change what to make of the conversation
 * @returns the entry carrying the changed conversation
 */
export function withConversation({
  entry,
  change,
}: {
  entry: RegistryEntry;
  change: (conversation: ConversationLog) => ConversationLog;
}): RegistryEntry {
  return entry.conversation === undefined ? entry : { ...entry, conversation: change(entry.conversation) };
}
