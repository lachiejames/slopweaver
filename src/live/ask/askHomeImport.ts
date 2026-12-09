/**
 * The retired `live/slack/*.jsonl` files of the three Slack ask ledgers, listed for their one-time import.
 *
 * The ONLY place the ask ledgers touch a legacy path (`stateHomePaths(...).live`): the store reads these files once, when
 * a ledger has no import marker, and never again.
 */
import { existsSync } from "node:fs";
import { relative } from "node:path";

import { ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../../stateHome.js";
import type { LedgerImportFile } from "../../store/ledgerImport.js";
import type { AskLedgerError } from "./errors.js";

/**
 * The one legacy file of a single-stream ledger, when it exists.
 *
 * @param home the state home
 * @param path the legacy file's absolute path
 * @returns the file to import, or none when this home never wrote one
 */
export function singleFileImport({ home, path }: { home: string; path: string }): readonly LedgerImportFile[] {
  if (!existsSync(path)) {
    return [];
  }
  return [{ path, relativePath: relative(home, path), stream: "" }];
}

/**
 * The retired ask-lifecycle log.
 *
 * @param home the state home
 * @returns `live/slack/asks.jsonl`, when present
 */
export function asksImportFiles({ home }: { home: string }): Result<readonly LedgerImportFile[], AskLedgerError> {
  return ok(singleFileImport({ home, path: stateHomePaths({ home }).live.slack.asksJsonl }));
}

/**
 * The retired ignored-asks registry.
 *
 * @param home the state home
 * @returns `live/slack/ignored-asks.jsonl`, when present
 */
export function ignoredAsksImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], AskLedgerError> {
  return ok(singleFileImport({ home, path: stateHomePaths({ home }).live.slack.ignoredAsksJsonl }));
}

/**
 * The retired ignored-conversations registry.
 *
 * @param home the state home
 * @returns `live/slack/ignored-conversations.jsonl`, when present
 */
export function ignoredConversationsImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], AskLedgerError> {
  return ok(singleFileImport({ home, path: stateHomePaths({ home }).live.slack.ignoredConversationsJsonl }));
}
