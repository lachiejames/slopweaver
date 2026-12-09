/**
 * The retired `live/slack/supersessions.jsonl`, listed for the `slack-supersessions` ledger's one-time import.
 *
 * The only place the supersession journal touches its old path; the store reads the file once, when the ledger has no
 * import marker, and never again.
 */
import { existsSync } from "node:fs";
import { relative } from "node:path";

import { ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../../../stateHome.js";
import type { LedgerImportFile } from "../../../store/ledgerImport.js";
import type { SupersessionError } from "./errors.js";

/**
 * The journal's one old file, when this home wrote one.
 *
 * @param home the state home
 * @returns the file to import, or none
 */
export function supersessionImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], SupersessionError> {
  const path = stateHomePaths({ home }).live.slack.supersessionsJsonl;
  if (!existsSync(path)) {
    return ok([]);
  }
  return ok([{ path, relativePath: relative(home, path), stream: "" }]);
}
