/**
 * The permanent ignore registry's effectful edge: append one entry, read the registry back — through the
 * `slack-ignored-asks` ledger (`./ports.ts`), never a file.
 *
 * Thin on purpose — every decision lives in `./ignore.ts`, which is pure and testable by calling it directly. Durable
 * per append: an ignore recorded and then lost to a crash would mean the SAME dropped tag gets re-surfaced and
 * re-judged, which defeats the whole point of a permanent registry. A store that cannot be reached is the caller's
 * refusal, never an empty registry that would un-ignore every ask.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { AskLedgerError } from "./errors.js";
import {
  foldIgnoredAsks,
  type IgnoredAsk,
  type IgnoredAskEntry,
  ignoredAskLine,
  parseIgnoredAsksLog,
} from "./ignore.js";
import type { IgnoreLedgerPort } from "./ports.js";

/**
 * Append one entry to the ignore registry.
 *
 * @param ignoredAsks the ignored-asks port
 * @param entry the ignore or unignore line to append
 * @param home the state home
 * @returns nothing once stored, or the ledger's refusal
 */
export async function appendIgnoredAsk({
  ignoredAsks,
  entry,
  home,
}: {
  ignoredAsks: IgnoreLedgerPort;
  entry: IgnoredAskEntry;
  home: string;
}): Promise<Result<void, AskLedgerError>> {
  return ignoredAsks.append({ home, line: ignoredAskLine({ entry }) });
}

/**
 * Read the ignore registry as the text the retired log held.
 *
 * @param ignoredAsks the ignored-asks port
 * @param home the state home
 * @returns the text, `""` for a home that has never ignored an ask, or the ledger's refusal
 */
export async function readIgnoredAsksText({
  ignoredAsks,
  home,
}: {
  ignoredAsks: IgnoreLedgerPort;
  home: string;
}): Promise<Result<string, AskLedgerError>> {
  return ignoredAsks.readAllText({ home });
}

/**
 * The registry, read fresh and folded — the ONE call every entrance (the listener's own capture,
 * `turn brief`/`dispatch`/`resume`/`answer`, `turn dispatch --sweep`, `listen recover`) makes to check "is this exact
 * ask permanently ignored", so all of them agree on the same read+parse+fold rather than each having a slightly
 * different one.
 *
 * @param ignoredAsks the ignored-asks port
 * @param home the state home
 * @returns the current registry, keyed by `ignoredAskKey`, or the ledger's refusal
 */
export async function currentlyIgnoredAsks({
  ignoredAsks,
  home,
}: {
  ignoredAsks: IgnoreLedgerPort;
  home: string;
}): Promise<Result<ReadonlyMap<string, IgnoredAsk>, AskLedgerError>> {
  const text = await ignoredAsks.readAllText({ home });
  if (text.isErr()) {
    return err(text.error);
  }
  return ok(foldIgnoredAsks({ entries: parseIgnoredAsksLog({ text: text.value }).entries }));
}
