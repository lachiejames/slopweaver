/*
 * Rewrite a stored description review as main wrote it before the packet carried thread history or bound its cited
 * evidence, for the write-check cases in `./prDescriptionReviewRun.test.ts` that prove such a receipt still opens
 * the write it covers.
 */
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { unwrap } from "../../../../../lib/result.js";
import { safeJsonStringify } from "../../../../../lib/safeJson.js";
import { manifestSha256Of } from "../../../../../outbound/github/descriptionReview.js";
import {
  listReadableReceipts,
  preparationsDirectory,
  readPreparationAtRoot,
  receiptsDirectory,
  writeReceiptOnce,
} from "../../../../../outbound/github/descriptionReviewStore.js";
import type {
  DescriptionReviewReceipt,
  StoredDescriptionReviewPreparation,
} from "../../../../../outbound/github/descriptionReviewTypes.js";
import { writeManifestOf } from "../../../../../outbound/github/descriptionReviewWriteMatch.js";

/**
 * Rewrite the one stored receipt and its preparation as main wrote them before the packet carried thread history:
 * a schema-2 receipt over a schema-3 preparation, each over the evidence-free manifest of that time, the shape of
 * every receipt already in flight.
 *
 * @param home the throwaway state home holding exactly one receipt
 */
export function storeReceiptAsLegacy({ home }: { home: string }): void {
  const receipt = listReadableReceipts({ home })[0]!;
  rmSync(join(receiptsDirectory({ home }), `${receipt.manifestSha256}.json`));
  const manifest = writeManifestOf({ manifest: receipt.manifest });
  const manifestSha256 = manifestSha256Of({ manifest });
  const legacyReceipt: DescriptionReviewReceipt = {
    manifest,
    manifestSha256,
    preparationId: receipt.preparationId,
    preparedBy: receipt.preparedBy,
    receiptId: receipt.receiptId,
    recordedAtIso: receipt.recordedAtIso,
    recordedBy: receipt.recordedBy,
    reviewId: receipt.reviewId,
    reviewer: receipt.reviewer,
    schemaVersion: 2,
    summary: receipt.summary,
    verdict: receipt.verdict,
  };
  unwrap(writeReceiptOnce({ home, receipt: legacyReceipt }));
  const directory = join(preparationsDirectory({ home }), receipt.preparationId);
  const preparation = unwrap(readPreparationAtRoot({ home, repoRoot: join(directory, "repo") }))!;
  const legacyPreparation = {
    baseSha: preparation.baseSha,
    createdAtIso: preparation.createdAtIso,
    headSha: preparation.headSha,
    manifest,
    manifestSha256,
    preparationId: preparation.preparationId,
    preparedBy: preparation.preparedBy,
    schemaVersion: 3,
  } satisfies StoredDescriptionReviewPreparation;
  writeFileSync(
    join(directory, "preparation.json"),
    `${safeJsonStringify({ label: "legacy preparation", space: 2, value: legacyPreparation })}\n`,
  );
}
