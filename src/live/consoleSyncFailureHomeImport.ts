/**
 * The console sync failure ledger's retired home file, read ONCE by the store's import and never again:
 * `$SLOPWEAVER_HOME/live/console-sync-failures.jsonl`, which the console server appended to before it inserted into
 * the store (`site/lib/consoleSyncFailureStore.ts`).
 *
 * This is the only module that names that path. Its lines are copied verbatim by the ledger import
 * (`src/store/ledgerImport.ts`) — its `{"generation":…}` header line included, which the reader skips as it always
 * did — and never decoded here. Only the CLI reader imports: the console server never reads the ledger.
 */
import { relative } from "node:path";

import { ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../stateHome.js";
import type { LedgerImportFile } from "../store/ledgerRegister.js";
import type { ConsoleSyncFailureStoreError } from "./consoleSyncFailureErrors.js";

/**
 * The retired ledger file, as the one file the `console-sync-failures` ledger imports.
 *
 * @param home the Slopweaver home
 * @returns the file, in the single (`''`) stream
 */
export function consoleSyncFailureImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], ConsoleSyncFailureStoreError> {
  const path = stateHomePaths({ home }).live.consoleSyncFailuresJsonl;
  return ok([{ path, relativePath: relative(home, path), stream: "" }]);
}
