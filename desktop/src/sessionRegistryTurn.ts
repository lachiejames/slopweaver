/**
 * A turn's two edges in the session registry: a prompt sent opens one, and its end sends the next held prompt or
 * leaves the session idle. Both the reducer (`sessionRegistry.ts`) and a Messenger turn (`sessionRegistryConversation.ts`)
 * deliver through here, so a typed-in message and a conversation turn start and end the same way.
 */
import { conversationOnTurnSent } from "./conversationLog";
import { echoOnSubmitted } from "./sessionEcho";
import {
  type PendingPrompt,
  type RegistryEntry,
  type RegistryStep,
  type SessionRegistry,
  withConversation,
  withEntry,
} from "./sessionRegistryShape";
import { usageOnPrompt, usageOnTurnClosed } from "./sessionUsage";
import type { AppSessionState } from "./wireBasics";

/** States a message can no longer reach: ended, or on the way out. */
export const ENDED: ReadonlySet<AppSessionState> = new Set(["closed", "failed", "stopping"]);

/**
 * The entry moved to another state, nothing else changed.
 *
 * @returns the entry in `state`
 */
export function withState({ entry, state }: { entry: RegistryEntry; state: AppSessionState }): RegistryEntry {
  return { ...entry, snapshot: { ...entry.snapshot, state } };
}

/**
 * A message sent opens a new turn; the worker is sent the whole text by the caller, the snapshot only its head. A
 * conversation turn starts in the conversation here, when it is sent and never when it was only accepted.
 *
 * @param prompt the message sent, and the conversation turn it opens when it is one
 * @param atIso when it was sent
 * @returns the entry with the turn opened
 */
export function submitted({
  entry,
  prompt,
  atIso,
}: {
  entry: RegistryEntry;
  prompt: PendingPrompt;
  atIso: string;
}): RegistryEntry {
  const { text, turn } = prompt;
  const snapshot = echoOnSubmitted({ atIso, snapshot: entry.snapshot, text });
  const sent: RegistryEntry = { ...entry, snapshot, usage: usageOnPrompt({ usage: entry.usage }) };
  if (turn === undefined) {
    return sent;
  }
  return withConversation({
    change: (conversation) =>
      conversationOnTurnSent({ atIso, clientTurnId: turn.clientTurnId, conversation, text, turnId: turn.turnId }),
    entry: sent,
  });
}

/**
 * A turn is over, however it ended: one that never reported its usage is counted missing.
 *
 * @param atIso when it ended
 * @returns the entry with the turn's usage closed
 */
export function closedTurn({ entry, atIso }: { entry: RegistryEntry; atIso: string }): RegistryEntry {
  return { ...entry, usage: usageOnTurnClosed({ atIso, usage: entry.usage }) };
}

/**
 * A turn's end, or a starting session's ready: the next held message goes now, else the session is idle.
 *
 * @param sessionId the session whose turn ended
 * @param atIso when it ended
 * @returns the registry after it, and the prompt to send when one was held
 */
export function onTurnEnded({
  registry,
  sessionId,
  atIso,
}: {
  registry: SessionRegistry;
  sessionId: string;
  atIso: string;
}): RegistryStep {
  const entry = registry.get(sessionId);
  if (entry === undefined) {
    return { registry, sends: [] };
  }
  const [next, ...rest] = entry.pending;
  if (next === undefined) {
    return {
      registry: withEntry({
        change: (held) => withState({ entry: closedTurn({ atIso, entry: held }), state: "idle" }),
        registry,
        sessionId,
      }),
      sends: [],
    };
  }
  return {
    registry: withEntry({
      change: (held) => ({
        ...submitted({ atIso, entry: closedTurn({ atIso, entry: held }), prompt: next }),
        pending: rest,
        urgent: Math.max(0, held.urgent - 1),
      }),
      registry,
      sessionId,
    }),
    sends: [{ instruction: { kind: "prompt", text: next.text }, sessionId }],
  };
}
