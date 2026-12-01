/**
 * What `github pr review-record` reads back from a packet before it writes a receipt: the units a schema-5 or
 * schema-6 review's ledger must account for, in the line shape its own property asked for, and the existing comments the reviewer was shown, both from the packet's HEAD commit.
 *
 * The ledger was already enforced when the review ran (`../../codex/reviewEvidenceLedger.ts`), but against whatever
 * units file the review was handed. Re-checking it here against the packet's own `description/units.txt` is what
 * binds the ledger to THIS packet: a review run over another packet's units, or over a shortened list, is refused
 * as about the wrong packet rather than recorded as a verdict over units it never named.
 *
 * The comments are copied into the receipt (schema 5) so a later write can tell a history-only change in them from
 * a live one without the packet (`./descriptionReviewHistoryCarry.ts`); they are re-hashed against the manifest's
 * digest first, so the receipt carries exactly what the reviewer read.
 */
import { errorMessage } from "#lib/errorMessage.js";
import { parseJson } from "#lib/jsonParse.js";
import { err, ok, type Result } from "#lib/result.js";

import { runGitChecked } from "../../codex/gitRun.js";
import { parseReviewEvidenceLedger, type ReviewEvidenceLedgerShape } from "../../codex/reviewEvidenceLedger.js";
import type { PageReviewCandidate } from "../../pages/review.js";
import { existingCommentsMatching } from "./descriptionReviewCommentShapes.js";
import { type DescriptionReviewError, DescriptionReviewErrors } from "./descriptionReviewErrors.js";
import { PACKET_EXISTING_COMMENTS_PATH, PACKET_UNITS_PATH } from "./descriptionReviewStore.js";
import type { ExistingPullRequestComment, ReviewableDescriptionPreparation } from "./descriptionReviewTypes.js";
import { parseDescriptionReviewUnits } from "./descriptionReviewUnits.js";

/** One file at the packet's head commit, or why it cannot be read. */
function headFile({
  repoRoot,
  preparation,
  path,
}: {
  repoRoot: string;
  preparation: ReviewableDescriptionPreparation;
  path: string;
}): Result<string, DescriptionReviewError> {
  try {
    return ok(
      runGitChecked({
        args: ["cat-file", "blob", `${preparation.headSha}:${path}`],
        cwd: repoRoot,
        label: "git cat-file",
      }),
    );
  } catch (error: unknown) {
    return err(
      DescriptionReviewErrors.preparationFailed({
        detail: `reading ${path} from ${repoRoot}: ${errorMessage({ error })}`,
      }),
    );
  }
}

/**
 * Hold a candidate's evidence to the packet's own units, when its preparation owes a ledger.
 *
 * @param candidate the review being recorded, with the evidence it answered
 * @param preparation the packet's preparation; schema 4 owes no ledger
 * @param repoRoot the packet repository
 * @returns true once the ledger names exactly this packet's units, or why the review is about another packet
 */
export function requirePacketLedger({
  candidate,
  preparation,
  repoRoot,
}: {
  candidate: PageReviewCandidate;
  preparation: ReviewableDescriptionPreparation;
  repoRoot: string;
}): Result<true, DescriptionReviewError> {
  if (preparation.schemaVersion === 4) {
    return ok(true);
  }
  // The shape is the one the packet's own property asked for, never the one the answer happens to use: a schema-5
  // packet records one verdict per unit, a schema-6 or schema-7 one every check of every unit.
  const lineShape: ReviewEvidenceLedgerShape = preparation.schemaVersion === 5 ? "unit-verdict-v1" : "per-check-v2";
  return headFile({ path: PACKET_UNITS_PATH, preparation, repoRoot })
    .andThen((text) =>
      parseDescriptionReviewUnits({ text }).mapErr((problems) =>
        DescriptionReviewErrors.preparationFailed({ detail: `${PACKET_UNITS_PATH}: ${problems.join("; ")}` }),
      ),
    )
    .andThen((units) =>
      parseReviewEvidenceLedger({ evidence: candidate.evidence, lineShape, units, verdict: candidate.verdict }).mapErr(
        (problems) =>
          DescriptionReviewErrors.wrongPacket({
            reviewId: candidate.id,
            why: `its evidence ledger does not account for this packet's ${PACKET_UNITS_PATH} (${problems.join("; ")}), so it was run over other units`,
          }),
      ),
    )
    .map((): true => true);
}

/**
 * The existing comments the packet showed its reviewer, exactly as its manifest hashed them.
 *
 * @param preparation the packet's preparation, whose manifest names the digest
 * @param repoRoot the packet repository
 * @returns the comments, or why they cannot be trusted
 */
export function readReviewedComments({
  preparation,
  repoRoot,
}: {
  preparation: ReviewableDescriptionPreparation;
  repoRoot: string;
}): Result<readonly ExistingPullRequestComment[], DescriptionReviewError> {
  const failed = ({ detail }: { detail: string }): DescriptionReviewError =>
    DescriptionReviewErrors.preparationFailed({ detail: `${PACKET_EXISTING_COMMENTS_PATH} ${detail}` });
  return headFile({ path: PACKET_EXISTING_COMMENTS_PATH, preparation, repoRoot }).andThen((text) => {
    const value = parseJson({ text });
    if (value.isErr()) {
      return err(failed({ detail: "is not JSON" }));
    }
    return existingCommentsMatching({
      existingCommentsSha256: preparation.manifest.existingCommentsSha256,
      source: PACKET_EXISTING_COMMENTS_PATH,
      value: value.value,
    });
  });
}
