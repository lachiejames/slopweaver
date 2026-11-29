/**
 * The tree delta a description review read, as its packet committed it and as its receipt carries it.
 *
 * `review-prepare` commits the delta as `change/delta.txt`; `review-record` reads it back from the ONE commit the
 * preparation's schema names ({@link packetDeltaCommit}), re-hashes it against the manifest's change digest, and copies
 * the entries into the receipt it writes. So a receipt from schema 4 needs no packet repository to be carried over an
 * immaterial change, and the preparation is spent the moment that receipt exists. A receipt written before schema 4
 * still names only the digest, and is read back from its packet exactly as before (`./descriptionReviewCarry.ts`).
 */
import { errorMessage } from "#lib/errorMessage.js";
import { err, ok, type Result } from "#lib/result.js";

import { runGitChecked } from "../../codex/gitRun.js";
import { changeDigestOf, type TreeDeltaEntry } from "./descriptionChangeDigest.js";
import { type DescriptionReviewError, DescriptionReviewErrors } from "./descriptionReviewErrors.js";
import { PACKET_DELTA_PATH } from "./descriptionReviewStore.js";
import type { StoredDescriptionReviewPreparation } from "./descriptionReviewTypes.js";

/**
 * The one packet commit a preparation's `change/delta.txt` sits at: the head from schema 3, where every text file
 * rides the diff, and the base under schema 2, written before that layout. Never both, so a packet missing its delta
 * fails closed rather than being read as the other layout.
 *
 * @returns the commit to read the delta from
 */
export function packetDeltaCommit({ preparation }: { preparation: StoredDescriptionReviewPreparation }): string {
  return preparation.schemaVersion === 2 ? preparation.baseSha : preparation.headSha;
}

/** One delta line: status, both modes, both blobs, then the path, which may itself carry spaces. */
const DELTA_LINE = /^([ADMT]) (\d{6}) (\d{6}) ([0-9a-f]{40,64}) ([0-9a-f]{40,64}) (.+)$/;

/** The header line naming the digest the delta was written under. */
const DELTA_HEADER = /^changeDigest ([0-9a-f]{64})$/;

/**
 * Parse a packet's `change/delta.txt` back into the entries it lists, and require them to hash to the digest its
 * header names.
 *
 * @param text the file's exact contents
 * @returns the entries, or the first thing about the file that does not read
 */
export function parseStoredTreeDelta({
  text,
}: {
  text: string;
}): Result<readonly TreeDeltaEntry[], DescriptionReviewError> {
  const failed = ({ detail }: { detail: string }): Result<readonly TreeDeltaEntry[], DescriptionReviewError> =>
    err(DescriptionReviewErrors.preparationFailed({ detail: `${PACKET_DELTA_PATH} ${detail}` }));
  const lines = text.split("\n");
  const header = DELTA_HEADER.exec(lines[0]!);
  if (header === null || lines.at(-1) !== "") {
    return failed({ detail: "does not open on its digest line and end on a newline" });
  }
  const entries: TreeDeltaEntry[] = [];
  for (const line of lines.slice(1, -1)) {
    const match = DELTA_LINE.exec(line);
    if (match === null) {
      return failed({ detail: `carries a line it cannot read: ${JSON.stringify(line)}` });
    }
    entries.push({
      newBlob: match[5]!,
      newMode: match[3]!,
      oldBlob: match[4]!,
      oldMode: match[2]!,
      path: match[6]!,
      status: match[1]!,
    });
  }
  if (changeDigestOf({ entries }) !== header[1]) {
    return failed({ detail: "does not hash to the digest it names" });
  }
  return ok(entries);
}

/**
 * Read the tree delta a packet committed, from the commit its preparation's schema names, and require it to be the
 * change set that preparation's manifest binds.
 *
 * @param repoRoot the packet repository
 * @param preparation the preparation that committed it
 * @returns the entries, re-hashed to the manifest's change digest, or why they cannot be trusted
 */
export function readPacketTreeDelta({
  repoRoot,
  preparation,
}: {
  repoRoot: string;
  preparation: StoredDescriptionReviewPreparation;
}): Result<readonly TreeDeltaEntry[], DescriptionReviewError> {
  let text: string;
  try {
    text = runGitChecked({
      args: ["cat-file", "blob", `${packetDeltaCommit({ preparation })}:${PACKET_DELTA_PATH}`],
      cwd: repoRoot,
      label: "git cat-file",
    });
  } catch (error: unknown) {
    return err(
      DescriptionReviewErrors.preparationFailed({ detail: `reading ${repoRoot}: ${errorMessage({ error })}` }),
    );
  }
  return parseStoredTreeDelta({ text }).andThen((entries) =>
    changeDigestOf({ entries }) === preparation.manifest.changeDigest
      ? ok(entries)
      : err(
          DescriptionReviewErrors.preparationFailed({
            detail: `${PACKET_DELTA_PATH} is not the change set preparation ${preparation.preparationId} bound`,
          }),
        ),
  );
}
