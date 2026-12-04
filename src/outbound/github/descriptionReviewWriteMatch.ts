/**
 * How a write verb finds the review that covers it, when a review is bound to evidence the write never sees.
 *
 * A receipt is stored under the digest of everything its review read, the cited evidence included
 * (`./descriptionReviewEvidenceDigest.ts`). `github stack push`, `github pr update` and `github pr review-status`
 * rebuild only what the write sends, so they cannot name that digest; they match every stored manifest's projection
 * onto what a write sends against their own, and the newest match decides. A receipt from before evidence was bound
 * holds a manifest that already is its own projection, so it still opens the write it covers.
 */
import { manifestSha256Of, newestFirst } from "./descriptionReview.js";
import type {
  DescriptionReviewManifest,
  DescriptionReviewReceipt,
  DescriptionWriteManifest,
} from "./descriptionReviewTypes.js";

/**
 * What a stored manifest says a write sends, its cited evidence set aside: the projection a write verb, which never
 * sees the evidence, matches receipts by. Every field is named, so a field added to the evidence-bound manifest is
 * never carried into the projection by accident; a field added to what a write sends is a field of both.
 *
 * Never the comparison a unit carry makes: a carry classifies its source by the whole stored manifest, so a check
 * that reads the evidence carries only from a source over the same evidence (`./descriptionReviewUnitCarryEvidence.ts`).
 *
 * @returns the schema-2 manifest of the same title, body, comments, images, rules and change set
 */
export function writeManifestOf({ manifest }: { manifest: DescriptionReviewManifest }): DescriptionWriteManifest {
  return {
    baseBranch: manifest.baseBranch,
    bodySha256: manifest.bodySha256,
    changeDigest: manifest.changeDigest,
    commentsSha256: manifest.commentsSha256,
    existingCommentsSha256: manifest.existingCommentsSha256,
    images: manifest.images,
    repository: manifest.repository,
    rulesSha256: manifest.rulesSha256,
    schemaVersion: 2,
    titleSha256: manifest.titleSha256,
  };
}

/**
 * Whether a stored manifest binds exactly what a write would send, whatever evidence its review read.
 *
 * @param want the evidence-free manifest the write would send
 * @param reviewed a manifest an earlier review was bound to
 * @returns true when every field but the evidence is equal
 */
export function sameWrite({
  want,
  reviewed,
}: {
  want: DescriptionWriteManifest;
  reviewed: DescriptionReviewManifest;
}): boolean {
  return (
    manifestSha256Of({ manifest: writeManifestOf({ manifest: reviewed }) }) === manifestSha256Of({ manifest: want })
  );
}

/**
 * The review that decides a write: the NEWEST receipt over exactly what it sends, whatever evidence each read. A
 * newer BROKEN one is never reached behind for an older CLEAN, and a newer CLEAN over repaired evidence supersedes an
 * older BROKEN, which is how a review broken for a missing record is answered by citing it.
 *
 * @param want the evidence-free manifest the write would send
 * @param receipts every receipt the store holds, read strictly
 * @returns the deciding receipt, or undefined when none binds these bytes
 */
export function newestReceiptForWrite({
  want,
  receipts,
}: {
  want: DescriptionWriteManifest;
  receipts: readonly DescriptionReviewReceipt[];
}): DescriptionReviewReceipt | undefined {
  return newestFirst({ receipts: receipts.filter((one) => sameWrite({ reviewed: one.manifest, want })) })[0];
}
