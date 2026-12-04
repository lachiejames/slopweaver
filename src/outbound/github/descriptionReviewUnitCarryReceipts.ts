/**
 * Where the per-unit carry meets the receipt store — pure: which stored receipts a carry may read, as the sources
 * `./descriptionReviewUnitCarry.ts` decides over, and the receipt a review with a unit ledger is written as.
 *
 * Kept apart from the carry's decision because both halves are about a receipt's stored shape (which schemas hold a
 * unit ledger and a head branch, which fields a source binds), not about which unit carries.
 */
import type { DescriptionPatchEvidence } from "./descriptionPatchEvidence.js";
import type {
  BranchBoundUnitLedgerReceipt,
  DescriptionReviewReceipt,
  SelfContainedReceipt,
  UnitLedgerReceipt,
} from "./descriptionReviewTypes.js";
import type { UnitCarryDecision } from "./descriptionReviewUnitCarry.js";
import type { UnitLedgerSource } from "./descriptionReviewUnitCarryEvidence.js";

/**
 * Every receipt a carry may read: schema 8 alone, named by number, since it is the one schema recording the head
 * branch a source must share. A schema-6 or schema-7 receipt still opens the exact write it reviewed, but nothing it
 * holds says which branch it belongs to, so it is never a source.
 *
 * @param receipts every receipt the store holds, read strictly
 * @returns one source per schema-8 receipt, bound to its branch and the edit its reviewer read
 */
export function unitLedgerSourcesOf({
  receipts,
}: {
  receipts: readonly DescriptionReviewReceipt[];
}): readonly UnitLedgerSource[] {
  return receipts.flatMap((receipt): UnitLedgerSource[] => {
    if (receipt.schemaVersion !== 8) {
      return [];
    }
    return [
      {
        headBranch: receipt.headBranch,
        manifest: receipt.manifest,
        packetReadmeSha256: receipt.packetReadmeSha256,
        preparationSchemaVersion: receipt.preparationSchemaVersion,
        receiptId: receipt.receiptId,
        recordedAtIso: receipt.recordedAtIso,
        reviewedChange: { entries: receipt.reviewedTreeDelta, patch: receipt.reviewedPatch },
        reviewedExistingComments: receipt.reviewedExistingComments,
        reviewedUnitLedger: receipt.reviewedUnitLedger,
      },
    ];
  });
}

/**
 * The schema-8 receipt a review of a schema-11 packet becomes: the self-contained receipt's fields, the effective
 * verdict and ledger after the carry, the fresh verdict and every override beside them, the evidence of the patch its
 * reviewer read, and the head branch its packet was prepared for.
 *
 * @param receipt the self-contained receipt the fresh review alone would have written
 * @param decision the carry's effective ledger, verdict and overrides
 * @param packetReadmeSha256 sha256 of the packet's README.md at its head commit
 * @param reviewedPatch the identity and binary paths of the packet's patch
 * @param headBranch the branch the preparation recorded, which a later carry must share
 * @returns the receipt to store under its manifest digest
 */
export function unitLedgerReceiptOf({
  receipt,
  decision,
  packetReadmeSha256,
  reviewedPatch,
  headBranch,
}: {
  receipt: SelfContainedReceipt;
  decision: UnitCarryDecision;
  packetReadmeSha256: string;
  reviewedPatch: DescriptionPatchEvidence;
  headBranch: string;
}): BranchBoundUnitLedgerReceipt {
  return {
    ...receipt,
    carriedUnits: decision.carried,
    freshVerdict: receipt.verdict,
    headBranch,
    packetReadmeSha256,
    preparationSchemaVersion: 11,
    reviewedPatch,
    reviewedUnitLedger: decision.units,
    schemaVersion: 8,
    verdict: decision.verdict,
  };
}

/**
 * The schema-7 receipt a review of a schema-8, schema-9 or schema-10 packet becomes: its fresh ledger and verdict with
 * nothing carried, since its packet recorded no head branch for a source to share, and the patch its reviewer read.
 *
 * @param receipt the self-contained receipt the fresh review wrote
 * @param decision the fresh ledger and verdict, carrying nothing
 * @param packetReadmeSha256 sha256 of the packet's README.md at its head commit
 * @param preparationSchemaVersion the six-check packet schema the review answered, which names its property
 * @param reviewedPatch the identity and binary paths of the packet's patch
 * @returns the receipt to store under its manifest digest
 */
export function branchlessUnitLedgerReceiptOf({
  receipt,
  decision,
  packetReadmeSha256,
  preparationSchemaVersion,
  reviewedPatch,
}: {
  receipt: SelfContainedReceipt;
  decision: UnitCarryDecision;
  packetReadmeSha256: string;
  preparationSchemaVersion: 8 | 9 | 10;
  reviewedPatch: DescriptionPatchEvidence;
}): UnitLedgerReceipt {
  return {
    ...receipt,
    carriedUnits: decision.carried,
    freshVerdict: receipt.verdict,
    packetReadmeSha256,
    preparationSchemaVersion,
    reviewedPatch,
    reviewedUnitLedger: decision.units,
    schemaVersion: 7,
    verdict: decision.verdict,
  };
}
