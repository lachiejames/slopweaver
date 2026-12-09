/**
 * The retired `live/slack/` LEDGERS of the turn lane — the progress logs, turn journals and checkpoint logs, one
 * `<channel>-<messageTs>.jsonl` stream per ask — listed for their ONE-TIME import into the store. The keyed half, and
 * why each file keeps its own modification time, is `./turnRecordHomeImport.ts`.
 */
import { statSync } from "node:fs";
import { join, relative } from "node:path";

import { err, ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../../stateHome.js";
import type { LedgerImportFile } from "../../store/ledgerImport.js";
import type { TurnRecordError, TurnRecordRegister } from "./turnRecordErrors.js";
import { askOnly, entriesOf, perAskFiles, unreadable } from "./turnRecordHomeImport.js";

/**
 * Ledger import files, each stamped with its modification time.
 *
 * @param files each file's path and stream
 * @param register the ledger importing them
 * @param home the state home
 * @returns the files, or the first that would not stat
 */
function ledgerFiles({
  files,
  register,
  home,
}: {
  files: readonly { readonly path: string; readonly stream: string }[];
  register: TurnRecordRegister;
  home: string;
}): Result<readonly LedgerImportFile[], TurnRecordError> {
  const listed: LedgerImportFile[] = [];
  for (const { path, stream } of files) {
    try {
      listed.push({ path, recordedAt: statSync(path).mtime, relativePath: relative(home, path), stream });
    } catch (error) {
      return err(unreadable({ error, home, path, register }));
    }
  }
  return ok(listed);
}

/**
 * A directory of `<askKey>.jsonl` files as ledger import files, one stream per ask.
 *
 * @param dir the directory
 * @param register the ledger importing it
 * @param home the state home
 * @returns the files, or the refusal
 */
function perAskJsonlFiles({
  dir,
  register,
  home,
}: {
  dir: string;
  register: TurnRecordRegister;
  home: string;
}): Result<readonly LedgerImportFile[], TurnRecordError> {
  const names = entriesOf({ dir, home, register });
  if (names.isErr()) {
    return err(names.error);
  }
  const files = names.value
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => ({ path: join(dir, name), stream: name.slice(0, -".jsonl".length) }));
  return ledgerFiles({ files, home, register });
}

/**
 * The retired progress logs, `live/slack/progress/<askKey>.jsonl`, one stream per ask.
 *
 * @param home the state home
 * @returns the files, or the refusal
 */
export function progressImportFiles({ home }: { home: string }): Result<readonly LedgerImportFile[], TurnRecordError> {
  return perAskJsonlFiles({ dir: stateHomePaths({ home }).live.slack.progress, home, register: "slack-progress" });
}

/**
 * The retired turn journals, `live/slack/turn-journal/<askKey>.jsonl`, one stream per ask.
 *
 * @param home the state home
 * @returns the files, or the refusal
 */
export function turnJournalImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], TurnRecordError> {
  return perAskJsonlFiles({
    dir: stateHomePaths({ home }).live.slack.turnJournal,
    home,
    register: "slack-turn-journal",
  });
}

/**
 * The retired checkpoint logs, `live/slack/checkpoints/<askKey>/log.jsonl`, one stream per ask.
 *
 * @param home the state home
 * @returns the files, or the refusal
 */
export function checkpointLogImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], TurnRecordError> {
  const register: TurnRecordRegister = "slack-checkpoint-log";
  const logs = perAskFiles({
    home,
    keyOf: askOnly,
    match: (name) => name === "log.jsonl",
    register,
    root: stateHomePaths({ home }).live.slack.checkpoints,
  });
  if (logs.isErr()) {
    return err(logs.error);
  }
  return ledgerFiles({ files: logs.value.map((log) => ({ path: log.path, stream: log.key })), home, register });
}
