/**
 * Where the per-unit carry meets the receipt store — pure: which stored receipts a carry may read, as the sources
 * `./descriptionReviewUnitCarry.ts` decides over, and the schema-7 receipt a carried review is written as.
 *
 * Kept apart from the carry's decision because both halves are about a receipt's stored shape (which schemas hold a
 * unit ledger, which fields a source binds), not about which unit carries.
 */
import type { DescriptionPatchEvidence } from "./descriptionPatchEvidence.js";
import type { DescriptionReviewReceipt, SelfContainedReceipt, UnitLedgerReceipt } from "./descriptionReviewTypes.js";
import type { UnitCarryDecision } from "./descriptionReviewUnitCarry.js";
import type { UnitLedgerSource } from "./descriptionReviewUnitCarryEvidence.js";

/**
 * Every receipt a carry may read: schemas 6 and 7, named by number, since no earlier schema stored a unit ledger.
 *
 * @param receipts every receipt the store holds, read strictly
 * @returns one source per schema-6 or schema-7 receipt, a schema-7 one bound to the edit its reviewer read
 */
export function unitLedgerSourcesOf({
  receipts,
}: {
  receipts: readonly DescriptionReviewReceipt[];
}): readonly UnitLedgerSource[] {
  return receipts.flatMap((receipt): UnitLedgerSource[] => {
    if (receipt.schemaVersion !== 6 && receipt.schemaVersion !== 7) {
      return [];
    }
    const fields = {
      manifest: receipt.manifest,
      packetReadmeSha256: receipt.packetReadmeSha256,
      preparationSchemaVersion: receipt.preparationSchemaVersion,
      receiptId: receipt.receiptId,
      recordedAtIso: receipt.recordedAtIso,
      reviewedExistingComments: receipt.reviewedExistingComments,
      reviewedUnitLedger: receipt.reviewedUnitLedger,
    };
    if (receipt.schemaVersion === 6) {
      return [{ ...fields, kind: "digest-bound" }];
    }
    const reviewedChange = { entries: receipt.reviewedTreeDelta, patch: receipt.reviewedPatch };
    return [{ ...fields, kind: "patch-bound", reviewedChange }];
  });
}

/**
 * The schema-7 receipt a review of a schema-8 or schema-9 packet becomes: the self-contained receipt's fields, the
 * effective verdict and ledger after the carry, the fresh verdict and every override beside them, and the evidence of
 * the patch its reviewer read.
 *
 * @param receipt the self-contained receipt the fresh review alone would have written
 * @param decision the carry's effective ledger, verdict and overrides
 * @param packetReadmeSha256 sha256 of the packet's README.md at its head commit
 * @param preparationSchemaVersion the six-check packet schema the review answered, which names its property
 * @param reviewedPatch the identity and binary paths of the packet's patch
 * @returns the receipt to store under its manifest digest
 */
export function unitLedgerReceiptOf({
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
