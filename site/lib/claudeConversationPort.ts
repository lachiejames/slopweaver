/**
 * The Claude Messenger card's three verbs as the console's adapter (`./claudeTypedConversation.ts`) calls them:
 * `cmux send` and `cmux stop` run to completion through `./spawnVerb.ts`, `cmux follow` streams through
 * `./spawnFollowVerb.ts`. Every one is a `slopweaver` verb against a card the desktop app hosts in plain view; the
 * console starts no model of its own (rule 2), and never runs `cmux close` — the card is the owner's to close.
 *
 * What each verb's ending MEANS is read here, purely, so it is tested over literal outcomes:
 *
 * - `send` exiting 2 is a usage refusal before anything reached the app, so nothing started: `refused`;
 * - `send` exiting otherwise, timing out or printing what cannot be read may have reached the app after the turn was
 *   taken, so the page is told it may have gone: `ambiguous`, never `refused`, so it is never sent twice.
 */
import type { Result } from "neverthrow";

import {
  type ClaudeSendAccepted,
  type ClaudeStopAccepted,
  sendAcceptedOf,
  stopAcceptedOf,
} from "./claudeConversationWire";
import { type FollowError, type FollowHandle, spawnFollowVerb } from "./spawnFollowVerb";
import { type SpawnOutcome, spawnVerb } from "./spawnVerb";

/** How long a send or a stop may take: the CLI's start and one round trip to the app. A judgement, as a call's step is. */
export const CLAUDE_VERB_BOUND_MS = 20_000;

/** The exit code a verb refuses its own arguments with, before it acts (`src/cli` `EXIT_USAGE`). */
const EXIT_USAGE = 2;

/** How one `cmux send` ended, read for what the page may be told. */
export type ClaudeSendOutcome =
  | { readonly kind: "accepted"; readonly accepted: ClaudeSendAccepted }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "ambiguous"; readonly reason: string };

/** How one `cmux stop` ended. */
export type ClaudeStopOutcome =
  | { readonly kind: "stopped"; readonly stopped: ClaudeStopAccepted }
  | { readonly kind: "failed"; readonly reason: string };

/** The card's verbs, handed in: the real ones by {@link claudeConversationPort}, plain fakes in a test. */
export interface ClaudeConversationPort {
  /** Open the owner's turn, keyed by the page's message id. */
  readonly send: (input: { handle: string; messageId: string; text: string }) => Promise<ClaudeSendOutcome>;
  /** Stop one running turn, leaving the card open. */
  readonly stopTurn: (input: { handle: string; turnId: string }) => Promise<ClaudeStopOutcome>;
  /** Read the card's events after a cursor, line by line, until it closes or is killed. */
  readonly follow: (input: {
    handle: string;
    after: number;
    boundMs: number;
    onLine: (line: string) => void;
    onEnd: (outcome: Result<void, FollowError>) => void;
  }) => FollowHandle;
}

/**
 * Read how `cmux send` ended.
 *
 * @param ran the verb's outcome
 * @returns accepted with its turn, refused when nothing reached the app, else ambiguous
 */
export function sendOutcomeOf({ ran }: { ran: SpawnOutcome }): ClaudeSendOutcome {
  if (!ran.ok) {
    if (ran.exitCode === EXIT_USAGE) {
      return { kind: "refused", reason: `the Claude card did not take the message: ${ran.notMeasured}` };
    }
    return { kind: "ambiguous", reason: `the Claude card may have taken it: ${ran.notMeasured}` };
  }
  const read = sendAcceptedOf({ out: ran.out });
  if (read.isErr()) {
    return { kind: "ambiguous", reason: `the Claude card may have taken it: ${read.error.message}` };
  }
  return { accepted: read.value, kind: "accepted" };
}

/**
 * Read how `cmux stop` ended.
 *
 * @param ran the verb's outcome
 * @returns the stop, or why it is not known to have happened
 */
export function stopOutcomeOf({ ran }: { ran: SpawnOutcome }): ClaudeStopOutcome {
  if (!ran.ok) {
    return { kind: "failed", reason: ran.notMeasured };
  }
  const read = stopAcceptedOf({ out: ran.out });
  if (read.isErr()) {
    return { kind: "failed", reason: read.error.message };
  }
  return { kind: "stopped", stopped: read.value };
}

/**
 * The argv of `cmux send` after `slopweaver`.
 *
 * @param handle the card's app handle
 * @param messageId the page's own id for the message, the turn's client key
 * @param text what the owner typed, already bounded by the say route
 * @returns the argv
 */
export function sendArgvOf({
  handle,
  messageId,
  text,
}: {
  handle: string;
  messageId: string;
  text: string;
}): readonly string[] {
  // The text rides last, after `--`, so a message that opens with a dash is never read as a flag.
  return ["cmux", "send", "--workspace", handle, "--harness", "app", "--message-id", messageId, "--", text];
}

/**
 * The argv of `cmux stop` after `slopweaver`.
 *
 * @param handle the card's app handle
 * @param turnId the turn to stop
 * @returns the argv
 */
export function stopArgvOf({ handle, turnId }: { handle: string; turnId: string }): readonly string[] {
  return ["cmux", "stop", handle, "--harness", "app", "--turn-id", turnId];
}

/**
 * The real verbs. A failure's title never carries the owner's text, since a failure prints it.
 *
 * @returns the port
 */
export function claudeConversationPort(): ClaudeConversationPort {
  return {
    follow: ({ after, boundMs, handle, onEnd, onLine }) => spawnFollowVerb({ after, boundMs, handle, onEnd, onLine }),
    send: async ({ handle, messageId, text }) => {
      const ran = await spawnVerb({
        argv: sendArgvOf({ handle, messageId, text }),
        timeoutMs: CLAUDE_VERB_BOUND_MS,
        title: "slopweaver cmux send",
      });
      return sendOutcomeOf({ ran });
    },
    stopTurn: async ({ handle, turnId }) => {
      const ran = await spawnVerb({
        argv: stopArgvOf({ handle, turnId }),
        timeoutMs: CLAUDE_VERB_BOUND_MS,
        title: "slopweaver cmux stop",
      });
      return stopOutcomeOf({ ran });
    },
  };
}
