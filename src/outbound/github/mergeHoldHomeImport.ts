/**
 * The merge hold's retired home files, read ONCE by the store's import and never again: the hold document
 * (`$SLOPWEAVER_HOME/live/github/merge-hold.json`, imported into singleton `github-merge-holds`) and its journal
 * (`live/github/hold-ledger.jsonl`, imported line for line into ledger `github-hold-ledger`).
 *
 * This is the only module that names those paths. The document is decoded STRICTLY here: a file that is there and
 * will not decode refuses the import, naming the file, because read as "nothing held" it would wave every landing
 * through a hold that may well stand. The journal is not decoded at all — its lines are copied verbatim by the
 * ledger import (`src/store/ledgerImport.ts`), and its reader stays as tolerant of a bad line as it always was.
 */
import { relative } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { readStrictFileIfPresent } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import { stateHomePaths } from "../../stateHome.js";
import type { LedgerImportFile } from "../../store/ledgerRegister.js";
import type { MergeHoldDocument } from "./mergeHold.js";
import { decodeMergeHoldDocument } from "./mergeHoldDecode.js";
import { type MergeHoldStoreError, MergeHoldStoreErrors } from "./mergeHoldErrors.js";

/**
 * The retired hold document the one-time import consults.
 *
 * @param home the Slopweaver home
 * @returns the document, `undefined` when no file is there, or why it would not read or decode
 */
export function readRetiredMergeHolds({
  home,
}: {
  home: string;
}): Result<MergeHoldDocument | undefined, MergeHoldStoreError> {
  const path = stateHomePaths({ home }).live.github.mergeHoldJson;
  const source = relative(home, path);
  const read = readStrictFileIfPresent({ operation: "read the retired merge hold", path });
  if (read.isErr()) {
    return err(MergeHoldStoreErrors.importUnreadable({ detail: read.error.message, source }));
  }
  if (read.value === null) {
    return ok(undefined);
  }
  let value: unknown;
  try {
    value = safeJsonParse({ label: "retired merge hold", text: read.value });
  } catch (cause) {
    return err(MergeHoldStoreErrors.importUnreadable({ detail: errorMessage({ error: cause }), source }));
  }
  const decoded = decodeMergeHoldDocument({ value });
  if (decoded.isErr()) {
    return err(MergeHoldStoreErrors.importUnreadable({ detail: decoded.error, source }));
  }
  return ok(decoded.value);
}

/**
 * The retired journal, as the one file the `github-hold-ledger` ledger imports.
 *
 * @param home the Slopweaver home
 * @returns the journal file, in the single (`''`) stream
 */
export function holdLedgerImportFiles({
  home,
}: {
  home: string;
}): Result<readonly LedgerImportFile[], MergeHoldStoreError> {
  const path = stateHomePaths({ home }).live.github.holdLedgerJsonl;
  return ok([{ path, relativePath: relative(home, path), stream: "" }]);
}
