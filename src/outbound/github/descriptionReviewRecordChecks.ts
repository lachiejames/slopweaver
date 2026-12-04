/**
 * What `github pr review-record` reads back from a packet before it writes a receipt: the units a schema-5 to schema-8
 * review's ledger must account for, in the line shape its own property asked for, and the existing comments the
 * reviewer was shown, both from the packet's HEAD commit. For a schema-8 packet it also hands back every unit as the
 * fresh ledger answered it and the README's digest, which a unit carry needs (`./descriptionReviewUnitCarry.ts`).
 *
 * The ledger was already enforced when the review ran (`../../codex/reviewEvidenceLedger.ts`), but against whatever
 * units file the review was handed. Re-checking it here against the packet's own `description/units.txt` is what
 * binds the ledger to THIS packet: a review run over another packet's units, or over a shortened list, is refused
 * as about the wrong packet rather than recorded as a verdict over units it never named.
 *
 * The comments are copied into the receipt (schema 5) so a later write can tell a history-only change in them, or
 * the reviewed round posted, from a live one without the packet (`./descriptionReviewCommentCarry.ts`); they are
 * re-hashed against the manifest's
 * digest first, so the receipt carries exactly what the reviewer read. For a schema-8 packet the patch's evidence is
 * read too (schema 7), so a carry survives a rebase that moved only the base under the same edit.
 */
import { errorMessage } from "#lib/errorMessage.js";
import { parseJson } from "#lib/jsonParse.js";
import { err, ok, type Result } from "#lib/result.js";

import { runGitChecked } from "../../codex/gitRun.js";
import { parseReviewEvidenceLedger, type ReviewEvidenceLedgerShape } from "../../codex/reviewEvidenceLedger.js";
import type { PageReviewCandidate } from "../../pages/review.js";
import type { TreeDeltaEntry } from "./descriptionChangeDigest.js";
import { type DescriptionPatchEvidence, descriptionPatchEvidenceOf } from "./descriptionPatchEvidence.js";
import { textSha256 } from "./descriptionReview.js";
import { existingCommentsMatching } from "./descriptionReviewCommentShapes.js";
import { type DescriptionReviewError, DescriptionReviewErrors } from "./descriptionReviewErrors.js";
import { isSentenceUnitId } from "./descriptionReviewSentences.js";
import {
  PACKET_DIFF_PATH,
  PACKET_EXISTING_COMMENTS_PATH,
  PACKET_README_PATH,
  PACKET_UNITS_PATH,
} from "./descriptionReviewStore.js";
import type { ExistingPullRequestComment, ReviewableDescriptionPreparation } from "./descriptionReviewTypes.js";
import { type FreshReviewedUnit, freshUnitsOf } from "./descriptionReviewUnitCarry.js";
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
 * What a packet's ledger gives a receipt: nothing to store under schemas 4 to 7, whose receipts carry no unit's
 * verdict, or under schema 8 to 11 every unit as the fresh six-check ledger answered it, with the README digest a
 * later carry must share. A schema-10 or schema-11 sentence line is not stored: its verdict already sits in its unit's
 * checks.
 */
export type PacketLedger =
  | { readonly kind: "none" }
  | {
      readonly kind: "six-check";
      readonly freshUnits: readonly FreshReviewedUnit[];
      readonly packetReadmeSha256: string;
      /** The six-check packet schema the review answered, which names its property. */
      readonly preparationSchemaVersion: 8 | 9 | 10 | 11;
    };

/**
 * The line shape a packet's own property asked for, never the one the answer happens to use: a schema-5 packet
 * records one verdict per unit, a schema-6 or schema-7 one five checks of every unit, a schema-8 or schema-9 one six,
 * and a schema-10 or schema-11 one six plus the per-sentence rulings of every sentence it lists.
 */
function lineShapeOf({ schemaVersion }: { schemaVersion: 5 | 6 | 7 | 8 | 9 | 10 | 11 }): ReviewEvidenceLedgerShape {
  if (schemaVersion === 5) {
    return "unit-verdict-v1";
  }
  if (schemaVersion === 10 || schemaVersion === 11) {
    return "sentence-audit-v4";
  }
  if (schemaVersion === 8 || schemaVersion === 9) {
    return "six-check-v3";
  }
  return "per-check-v2";
}

/**
 * Hold a candidate's evidence to the packet's own units, when its preparation owes a ledger.
 *
 * @param candidate the review being recorded, with the evidence it answered
 * @param preparation the packet's preparation; schema 4 owes no ledger
 * @param repoRoot the packet repository
 * @returns what the ledger gives the receipt once it names exactly this packet's units, or why the review is about
 *   another packet
 */
export function requirePacketLedger({
  candidate,
  preparation,
  repoRoot,
}: {
  candidate: PageReviewCandidate;
  preparation: ReviewableDescriptionPreparation;
  repoRoot: string;
}): Result<PacketLedger, DescriptionReviewError> {
  if (preparation.schemaVersion === 4) {
    return ok({ kind: "none" });
  }
  const schemaVersion = preparation.schemaVersion;
  const lineShape = lineShapeOf({ schemaVersion });
  return headFile({ path: PACKET_UNITS_PATH, preparation, repoRoot })
    .andThen((text) =>
      parseDescriptionReviewUnits({ text }).mapErr((problems) =>
        DescriptionReviewErrors.preparationFailed({ detail: `${PACKET_UNITS_PATH}: ${problems.join("; ")}` }),
      ),
    )
    .andThen((units) =>
      parseReviewEvidenceLedger({ evidence: candidate.evidence, lineShape, units, verdict: candidate.verdict })
        .mapErr((problems) =>
          DescriptionReviewErrors.wrongPacket({
            reviewId: candidate.id,
            why: `its evidence ledger does not account for this packet's ${PACKET_UNITS_PATH} (${problems.join("; ")}), so it was run over other units`,
          }),
        )
        .map((ledger) => ({ ledger, units })),
    )
    .andThen(({ ledger, units }): Result<PacketLedger, DescriptionReviewError> => {
      if (schemaVersion !== 8 && schemaVersion !== 9 && schemaVersion !== 10 && schemaVersion !== 11) {
        return ok({ kind: "none" });
      }
      // A sentence line has already been held to its unit's checks by the ledger parse; the receipt stores units.
      const unitsOnly = units.filter((unit) => !isSentenceUnitId({ id: unit.id }));
      const unitLines = { ...ledger, lines: ledger.lines.filter((line) => line.kind !== "sentence") };
      return freshUnitsOf({ ledger: unitLines, units: unitsOnly })
        .mapErr((problems) => DescriptionReviewErrors.wrongPacket({ reviewId: candidate.id, why: problems.join("; ") }))
        .andThen((freshUnits) =>
          headFile({ path: PACKET_README_PATH, preparation, repoRoot }).map((readme): PacketLedger => ({
            freshUnits,
            kind: "six-check",
            packetReadmeSha256: textSha256({ text: readme }),
            preparationSchemaVersion: schemaVersion,
          })),
        );
    });
}

/**
 * The evidence of the patch the packet showed its reviewer, read at its head commit beside the delta it was prepared
 * over, so a later carry can tell the same edit over a moved base from a changed edit (`./descriptionPatchEvidence.ts`).
 *
 * @param preparation the packet's preparation, whose head commit holds the patch
 * @param repoRoot the packet repository
 * @param reviewedTreeDelta the packet's delta, already re-hashed to its manifest's change digest
 * @returns the patch identity and binary paths, or why the patch cannot be read as that delta's
 */
export function readReviewedPatchEvidence({
  preparation,
  repoRoot,
  reviewedTreeDelta,
}: {
  preparation: ReviewableDescriptionPreparation;
  repoRoot: string;
  reviewedTreeDelta: readonly TreeDeltaEntry[];
}): Result<DescriptionPatchEvidence, DescriptionReviewError> {
  return headFile({ path: PACKET_DIFF_PATH, preparation, repoRoot }).andThen((patch) =>
    descriptionPatchEvidenceOf({ entries: reviewedTreeDelta, patch }).mapErr((mismatch) =>
      DescriptionReviewErrors.preparationFailed({ detail: `${PACKET_DIFF_PATH}: ${mismatch.message}` }),
    ),
  );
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
