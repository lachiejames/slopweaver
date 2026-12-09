/**
 * The three ask ledgers read together, for the verbs that judge an ask against all of them at once: the lifecycle's
 * events, the ignored asks and the ignored conversations. One read each, in a fixed order, and the first refusal wins —
 * a ledger that cannot be read cannot say an ask is not ignored or not captured, so the verb refuses rather than judge on
 * what is left.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { AskLedgerError } from "./errors.js";
import type { IgnoredAsk } from "./ignore.js";
import type { IgnoredConversation } from "./ignoredConversation.js";
import { currentlyIgnoredConversations } from "./ignoredConversationStore.js";
import { currentlyIgnoredAsks } from "./ignoreStore.js";
import { type AskLifecycleEvent, parseAskLifecycleLog } from "./lifecycle.js";
import type { SlackAskLedgers } from "./ports.js";

/** What the three ledgers held at one read. */
export interface AskContext {
  /** Every lifecycle event that decoded, in ledger order. */
  readonly events: readonly AskLifecycleEvent[];
  /** The 1-indexed lifecycle lines that did not decode. */
  readonly unreadable: readonly number[];
  readonly ignoredAsks: ReadonlyMap<string, IgnoredAsk>;
  readonly ignoredConversations: ReadonlyMap<string, IgnoredConversation>;
}

/**
 * Read the lifecycle and both ignore registries.
 *
 * @param askLedgers the three ask ledgers
 * @param home the state home
 * @returns what they held, or the first ledger's refusal
 */
export async function readAskContext({
  askLedgers,
  home,
}: {
  askLedgers: SlackAskLedgers;
  home: string;
}): Promise<Result<AskContext, AskLedgerError>> {
  const text = await askLedgers.asks.readAll({ home });
  if (text.isErr()) {
    return err(text.error);
  }
  const ignoredAsks = await currentlyIgnoredAsks({ home, ignoredAsks: askLedgers.ignoredAsks });
  if (ignoredAsks.isErr()) {
    return err(ignoredAsks.error);
  }
  const ignoredConversations = await currentlyIgnoredConversations({
    home,
    ignoredConversations: askLedgers.ignoredConversations,
  });
  if (ignoredConversations.isErr()) {
    return err(ignoredConversations.error);
  }
  const parsed = parseAskLifecycleLog({ text: text.value });
  return ok({
    events: parsed.events,
    ignoredAsks: ignoredAsks.value,
    ignoredConversations: ignoredConversations.value,
    unreadable: parsed.unreadable,
  });
}
