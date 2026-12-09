/**
 * The retired `live/slack/witness-outcomes.jsonl`, listed for the `slack-witness-outcomes` ledger's one-time import.
 * The only place the witness journal touches its old path.
 */
import { existsSync } from "node:fs";
import { relative } from "node:path";

import { ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../../stateHome.js";
import type { LedgerImportFile } from "../../store/ledgerImport.js";
import type { WitnessJournalError } from "./errors.js";

/**
 * The journal's one old file, when this home wrote one.
 *
 * @param home the state home
 * @returns the file to import, or none
 */
export function witnessJournalImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], WitnessJournalError> {
  const path = stateHomePaths({ home }).live.slack.witnessOutcomesJsonl;
  if (!existsSync(path)) {
    return ok([]);
  }
  return ok([{ path, relativePath: relative(home, path), stream: "" }]);
}
