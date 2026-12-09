/**
 * The one-time import of the reviewer map's retired home file, `$SLOPWEAVER_HOME/live/vuln/reviewers.json`.
 *
 * The ONLY module that reads that path. `./reviewerMapStore.ts` hands it to the `vuln-reviewers` register as its
 * `readImport`, which consults it only while the store holds no row: the file is inserted at revision 1 and from
 * then on a hand edit of it changes nothing (the documented upgrade boundary). An absent file is no roster to
 * import; a file that will not read, or is not a map, refuses the import rather than reading as empty.
 */
import { errorMessage } from "#lib/errorMessage.js";
import { readStrictFileIfPresent } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import { stateHomePaths } from "../../stateHome.js";
import {
  decodeVulnReviewerMap,
  type VulnReviewerError,
  VulnReviewerErrors,
  type VulnReviewerMap,
} from "./reviewerMap.js";

/**
 * Read one reviewer-map file's text and decode it — the retired home file and the owner's `reviewers set --file`
 * alike, so both refuse the same way.
 *
 * @param path the file to read
 * @param operation the boundary label carried into a failed read
 * @returns the map, `undefined` when nothing is at the path, or why it would not read or decode
 */
export function readVulnReviewerMapFile({
  operation,
  path,
}: {
  operation: string;
  path: string;
}): Result<VulnReviewerMap | undefined, VulnReviewerError> {
  const read = readStrictFileIfPresent({ operation, path });
  if (read.isErr()) {
    return err(VulnReviewerErrors.unreadable({ path, why: read.error.message }));
  }
  if (read.value === null) {
    return ok(undefined);
  }
  let value: unknown;
  try {
    value = safeJsonParse({ label: "reviewer map", text: read.value });
  } catch (cause) {
    return err(VulnReviewerErrors.invalid({ source: path, why: errorMessage({ error: cause }) }));
  }
  return decodeVulnReviewerMap({ source: path, value });
}

/**
 * The retired home file the `vuln-reviewers` register imports once.
 *
 * @param home the state home the retired file sits under
 * @returns the map, `undefined` when no file is there, or why it would not read
 */
export function readReviewerMapHomeImport({
  home,
}: {
  home: string;
}): Result<VulnReviewerMap | undefined, VulnReviewerError> {
  return readVulnReviewerMapFile({
    operation: "read the retired reviewer map",
    path: stateHomePaths({ home }).live.vuln.reviewersJson,
  });
}
