/**
 * Persistence for the `slack finding-followups` document: one file, replaced atomically on every `--write`, exactly as
 * `./awaitingStore.ts` keeps its sibling — a snapshot the seated chase session reads, never a log.
 */

import { homeCachePaths } from "../../homeCache.js";
import type { IngestError } from "../../lib/ingestError.js";
import { err, type Result } from "../../lib/result.js";
import { safeFs } from "../../lib/safeBoundary.js";
import { writeFileAtomic } from "../../lib/writeAtomic.js";
import { type FindingFollowupsDocument, renderFindingFollowupsJson } from "./findingFollowupsDocument.js";

/**
 * Atomically replace `slack/finding-followups.json` in the given home's cache directory with this document.
 *
 * @param document the document to persist
 * @param home the state home to write under
 * @returns the path written, or the typed filesystem error that stopped it, the previous file still standing
 */
export function writeFindingFollowupsDocument({
  document,
  home,
}: {
  document: FindingFollowupsDocument;
  home: string;
}): Result<{ readonly path: string }, IngestError> {
  const cache = homeCachePaths({ home });
  if (cache.isErr()) {
    return err({ kind: "io", message: cache.error.message, operation: "writeFindingFollowupsDocument", path: home });
  }
  const path = cache.value.slack.findingFollowupsJson;
  const contents = `${renderFindingFollowupsJson({ document })}\n`;
  return safeFs({
    execute: () => {
      writeFileAtomic({ contents, path });
      return { path };
    },
    operation: "writeFindingFollowupsDocument",
    path,
  });
}
