/**
 * The permanent conversation-ignore registry's effectful edge: append one entry, read the registry back — through the
 * `slack-ignored-conversations` ledger (`./ports.ts`), never a file.
 *
 * Thin on purpose, the same shape as `./ignoreStore.ts` — every decision lives in `./ignoredConversation.ts`. Durable
 * per append, for the same reason: an ignore lost to a crash means the SAME channel gets re-considered. A store that
 * cannot be reached is the caller's refusal, never an empty registry.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { AskLedgerError } from "./errors.js";
import {
  foldIgnoredConversations,
  type IgnoredConversation,
  ignoredConversationLine,
  parseIgnoredConversationsLog,
} from "./ignoredConversation.js";
import type { IgnoreLedgerPort } from "./ports.js";

/**
 * Append one entry to the conversation-ignore registry.
 *
 * @param ignoredConversations the ignored-conversations port
 * @param entry the entry to append
 * @param home the state home
 * @returns nothing once stored, or the ledger's refusal
 */
export async function appendIgnoredConversation({
  ignoredConversations,
  entry,
  home,
}: {
  ignoredConversations: IgnoreLedgerPort;
  entry: IgnoredConversation;
  home: string;
}): Promise<Result<void, AskLedgerError>> {
  return ignoredConversations.append({ home, line: ignoredConversationLine({ entry }) });
}

/**
 * Read the conversation-ignore registry as the text the retired log held.
 *
 * @param ignoredConversations the ignored-conversations port
 * @param home the state home
 * @returns the text, `""` for a home that has never ignored a conversation, or the ledger's refusal
 */
export async function readIgnoredConversationsText({
  ignoredConversations,
  home,
}: {
  ignoredConversations: IgnoreLedgerPort;
  home: string;
}): Promise<Result<string, AskLedgerError>> {
  return ignoredConversations.readAllText({ home });
}

/**
 * The registry, read fresh and folded — the ONE call every entrance makes to check "is this conversation permanently
 * ignored", so all of them agree on the same read+parse+fold rather than each building its own.
 *
 * @param ignoredConversations the ignored-conversations port
 * @param home the state home
 * @returns the current registry, keyed by `channel`, or the ledger's refusal
 */
export async function currentlyIgnoredConversations({
  ignoredConversations,
  home,
}: {
  ignoredConversations: IgnoreLedgerPort;
  home: string;
}): Promise<Result<ReadonlyMap<string, IgnoredConversation>, AskLedgerError>> {
  const text = await ignoredConversations.readAllText({ home });
  if (text.isErr()) {
    return err(text.error);
  }
  return ok(foldIgnoredConversations({ entries: parseIgnoredConversationsLog({ text: text.value }).entries }));
}
