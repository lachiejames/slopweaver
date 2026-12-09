/**
 * The retired `live/slack/placements.jsonl`, listed for the `slack-placements` ledger's one-time import. The only place
 * the placement journal touches its old path.
 */
import { existsSync } from "node:fs";
import { relative } from "node:path";

import { ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../../stateHome.js";
import type { LedgerImportFile } from "../../store/ledgerImport.js";
import type { PlacementJournalError } from "./placementErrors.js";

/**
 * The journal's one old file, when this home wrote one.
 *
 * @param home the state home
 * @returns the file to import, or none
 */
export function placementImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], PlacementJournalError> {
  const path = stateHomePaths({ home }).live.slack.placementsJsonl;
  if (!existsSync(path)) {
    return ok([]);
  }
  return ok([{ path, relativePath: relative(home, path), stream: "" }]);
}
